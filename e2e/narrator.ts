import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Page } from "@playwright/test";

export type TtsProvider =
  | "elevenlabs"
  | "openai"
  | "edge-tts"
  | "piper"
  | "say"
  | "espeak-ng"
  | "espeak"
  | "ffmpeg-flite";

export interface NarrationCue {
  index: number;
  text: string;
  audioPath: string;
  startMs: number;
  durationMs: number;
  endMs: number;
}

export interface NarratorOptions {
  enabled?: boolean;
  provider?: TtsProvider | "auto";
  voice?: string;
  model?: string;
  cacheDir?: string;
  useCache?: boolean;
  burnSubtitles?: boolean;
  padAfterCueMs?: number;
  minGapBetweenCuesMs?: number;
}

export interface PrerenderSummary {
  provider: TtsProvider;
  total: number;
  cached: number;
  synthesized: number;
  cacheDir: string | null;
}

export interface ComposedVideoResult {
  videoPath: string;
  srtPath: string;
  vttPath: string;
  provider: TtsProvider;
  durationSec: number;
  cueCount: number;
}

function commandExists(cmd: string): boolean {
  try {
    execFileSync("which", [cmd], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

function ffmpegHasFlite(): boolean {
  try {
    const out = execFileSync("ffmpeg", ["-hide_banner", "-filters"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    return /\bflite\b/.test(out);
  } catch {
    return false;
  }
}

export function hasElevenLabsConfig(): boolean {
  const apiKey = process.env.ELEVENLABS_API_KEY?.trim();
  const voiceId = (
    process.env.ELEVENLABS_VOICE_ID || process.env.DEMO_TTS_VOICE
  )?.trim();
  return Boolean(apiKey && voiceId);
}

export function detectTtsProvider(
  requested: TtsProvider | "auto" = "auto",
): TtsProvider {
  if (requested !== "auto") {
    return requested;
  }
  if (hasElevenLabsConfig()) return "elevenlabs";
  if (commandExists("edge-tts")) return "edge-tts";
  if (commandExists("piper") && process.env.DEMO_PIPER_MODEL) return "piper";
  if (process.env.OPENAI_API_KEY && !process.env.OPENAI_BASE_URL) {
    return "openai";
  }
  if (process.platform === "darwin" && commandExists("say")) return "say";
  if (commandExists("espeak-ng")) return "espeak-ng";
  if (commandExists("espeak")) return "espeak";
  if (ffmpegHasFlite()) return "ffmpeg-flite";

  throw new Error(
    "No TTS engine found for narrated demo video. Set ELEVENLABS_API_KEY + ELEVENLABS_VOICE_ID, install edge-tts/espeak-ng/piper/ffmpeg(libflite), or set OPENAI_API_KEY.",
  );
}

export function resolveEffectiveVoice(
  provider: TtsProvider,
  explicitVoice?: string,
): string {
  if (provider === "elevenlabs") {
    return (
      explicitVoice ||
      process.env.ELEVENLABS_VOICE_ID ||
      process.env.DEMO_TTS_VOICE ||
      ""
    ).trim();
  }
  if (provider === "openai") return explicitVoice || "nova";
  if (provider === "edge-tts") return explicitVoice || "en-US-AriaNeural";
  if (provider === "ffmpeg-flite") return explicitVoice || "slt";
  return explicitVoice || "default";
}

export function resolveEffectiveModel(
  provider: TtsProvider,
  explicitModel?: string,
): string {
  if (provider === "elevenlabs") {
    return (
      explicitModel ||
      process.env.ELEVENLABS_MODEL_ID ||
      process.env.DEMO_TTS_MODEL ||
      "eleven_multilingual_v2"
    ).trim();
  }
  if (provider === "openai") {
    return explicitModel || process.env.DEMO_TTS_MODEL || "tts-1";
  }
  if (provider === "piper") {
    return explicitModel || process.env.DEMO_PIPER_MODEL || "";
  }
  return explicitModel || "default";
}

export function probeDurationMs(mediaPath: string): number {
  const out = execFileSync(
    "ffprobe",
    [
      "-v",
      "error",
      "-show_entries",
      "format=duration",
      "-of",
      "default=noprint_wrappers=1:nokey=1",
      mediaPath,
    ],
    { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  ).trim();
  const seconds = Number.parseFloat(out);
  if (!Number.isFinite(seconds) || seconds <= 0) {
    throw new Error(`Could not probe duration for ${mediaPath}: "${out}"`);
  }
  return Math.round(seconds * 1000);
}

async function synthesizeWithElevenLabs(
  text: string,
  outWavPath: string,
  voiceId: string,
  modelId: string,
  tempDir: string,
): Promise<void> {
  const apiKey = process.env.ELEVENLABS_API_KEY?.trim();
  if (!apiKey) {
    throw new Error(
      "ELEVENLABS_API_KEY is required when using ElevenLabs TTS",
    );
  }
  if (!voiceId) {
    throw new Error(
      "ELEVENLABS_VOICE_ID (or DEMO_TTS_VOICE) is required when using ElevenLabs TTS",
    );
  }

  const baseUrl = (
    process.env.ELEVENLABS_BASE_URL || "https://api.elevenlabs.io"
  ).replace(/\/+$/, "");
  const url = `${baseUrl}/v1/text-to-speech/${encodeURIComponent(voiceId)}`;

  const resp = await fetch(url, {
    method: "POST",
    headers: {
      "xi-api-key": apiKey,
      "Content-Type": "application/json",
      Accept: "audio/mpeg",
    },
    body: JSON.stringify({
      text,
      model_id: modelId,
    }),
  });
  if (!resp.ok) {
    const body = await resp.text();
    throw new Error(`ElevenLabs TTS failed (${resp.status}): ${body}`);
  }

  const rawMp3Path = path.join(
    tempDir,
    `elevenlabs-raw-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.mp3`,
  );
  const bytes = Buffer.from(await resp.arrayBuffer());
  writeFileSync(rawMp3Path, bytes);
  execFileSync(
    "ffmpeg",
    ["-y", "-i", rawMp3Path, "-ar", "44100", "-ac", "1", outWavPath],
    { stdio: "ignore" },
  );
}

async function synthesizeWithOpenAi(
  text: string,
  outWavPath: string,
  voice: string,
  model: string,
  tempDir: string,
): Promise<void> {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) {
    throw new Error("OPENAI_API_KEY is required when DEMO_TTS_PROVIDER=openai");
  }
  const resp = await fetch("https://api.openai.com/v1/audio/speech", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model,
      voice,
      input: text,
      response_format: "wav",
    }),
  });
  if (!resp.ok) {
    const body = await resp.text();
    throw new Error(`OpenAI TTS failed (${resp.status}): ${body}`);
  }
  const rawPath = path.join(tempDir, `openai-raw-${Date.now()}.wav`);
  const bytes = Buffer.from(await resp.arrayBuffer());
  writeFileSync(rawPath, bytes);
  execFileSync(
    "ffmpeg",
    ["-y", "-i", rawPath, "-ar", "44100", "-ac", "1", outWavPath],
    { stdio: "ignore" },
  );
}

export async function synthesizeClip(
  text: string,
  outWavPath: string,
  provider: TtsProvider,
  voice: string | undefined,
  tempDir: string,
  model?: string,
): Promise<number> {
  if (provider === "elevenlabs") {
    await synthesizeWithElevenLabs(
      text,
      outWavPath,
      resolveEffectiveVoice("elevenlabs", voice),
      resolveEffectiveModel("elevenlabs", model),
      tempDir,
    );
    return probeDurationMs(outWavPath);
  }

  if (provider === "openai") {
    await synthesizeWithOpenAi(
      text,
      outWavPath,
      resolveEffectiveVoice("openai", voice),
      resolveEffectiveModel("openai", model),
      tempDir,
    );
    return probeDurationMs(outWavPath);
  }

  if (provider === "edge-tts") {
    const mp3Path = outWavPath.replace(/\.wav$/, ".mp3");
    execFileSync(
      "edge-tts",
      [
        "--voice",
        voice || "en-US-AriaNeural",
        "--text",
        text,
        "--write-media",
        mp3Path,
      ],
      { stdio: "ignore" },
    );
    execFileSync(
      "ffmpeg",
      ["-y", "-i", mp3Path, "-ar", "44100", "-ac", "1", outWavPath],
      { stdio: "ignore" },
    );
    return probeDurationMs(outWavPath);
  }

  if (provider === "piper") {
    const piperModel = process.env.DEMO_PIPER_MODEL;
    if (!piperModel) {
      throw new Error("DEMO_PIPER_MODEL must be set when using piper TTS");
    }
    const rawWav = outWavPath.replace(/\.wav$/, ".raw.wav");
    execFileSync("piper", ["--model", piperModel, "--output_file", rawWav], {
      input: text,
      stdio: ["pipe", "ignore", "ignore"],
    });
    execFileSync(
      "ffmpeg",
      ["-y", "-i", rawWav, "-ar", "44100", "-ac", "1", outWavPath],
      { stdio: "ignore" },
    );
    return probeDurationMs(outWavPath);
  }

  if (provider === "say") {
    const aiffPath = outWavPath.replace(/\.wav$/, ".aiff");
    const args = ["-o", aiffPath];
    if (voice) args.push("-v", voice);
    args.push(text);
    execFileSync("say", args, { stdio: "ignore" });
    execFileSync(
      "ffmpeg",
      ["-y", "-i", aiffPath, "-ar", "44100", "-ac", "1", outWavPath],
      { stdio: "ignore" },
    );
    return probeDurationMs(outWavPath);
  }

  if (provider === "espeak-ng" || provider === "espeak") {
    const rawWav = outWavPath.replace(/\.wav$/, ".raw.wav");
    const args = ["-w", rawWav, "-s", "165"];
    if (voice) args.push("-v", voice);
    args.push(text);
    execFileSync(provider, args, { stdio: "ignore" });
    execFileSync(
      "ffmpeg",
      ["-y", "-i", rawWav, "-ar", "44100", "-ac", "1", outWavPath],
      { stdio: "ignore" },
    );
    return probeDurationMs(outWavPath);
  }

  // Zero-dependency offline fallback: ffmpeg's built-in libflite source.
  const textFile = outWavPath.replace(/\.wav$/, ".txt");
  writeFileSync(textFile, text, "utf8");
  const escapedPath = textFile.replace(/\\/g, "\\\\").replace(/:/g, "\\:");
  const fliteVoice = voice || "slt";
  execFileSync(
    "ffmpeg",
    [
      "-y",
      "-f",
      "lavfi",
      "-i",
      `flite=textfile=${escapedPath}:voice=${fliteVoice}`,
      "-ar",
      "44100",
      "-ac",
      "1",
      outWavPath,
    ],
    { stdio: "ignore" },
  );
  return probeDurationMs(outWavPath);
}

function formatTimestamp(ms: number, decimalSep: "," | "."): string {
  const clamped = Math.max(0, Math.round(ms));
  const hours = Math.floor(clamped / 3600000);
  const minutes = Math.floor((clamped % 3600000) / 60000);
  const seconds = Math.floor((clamped % 60000) / 1000);
  const millis = clamped % 1000;
  return (
    String(hours).padStart(2, "0") +
    ":" +
    String(minutes).padStart(2, "0") +
    ":" +
    String(seconds).padStart(2, "0") +
    decimalSep +
    String(millis).padStart(3, "0")
  );
}

export function buildSrt(cues: NarrationCue[]): string {
  return (
    cues
      .map(
        (cue, idx) =>
          `${idx + 1}\n${formatTimestamp(cue.startMs, ",")} --> ${formatTimestamp(cue.endMs, ",")}\n${cue.text}\n`,
      )
      .join("\n") + "\n"
  );
}

export function buildVtt(cues: NarrationCue[]): string {
  const body = cues
    .map(
      (cue, idx) =>
        `${idx + 1}\n${formatTimestamp(cue.startMs, ".")} --> ${formatTimestamp(cue.endMs, ".")}\n${cue.text}\n`,
    )
    .join("\n");
  return `WEBVTT\n\n${body}\n`;
}

interface CachedClip {
  audioPath: string;
  durationMs: number;
  fromCache: boolean;
}

interface CacheMetadata {
  v: 1;
  provider: TtsProvider;
  voice: string;
  model: string;
  text: string;
  durationMs: number;
  createdAt: string;
}

export class DemoNarrator {
  readonly enabled: boolean;
  readonly provider: TtsProvider | null;
  readonly voice: string | undefined;
  readonly model: string | undefined;
  readonly useCache: boolean;
  readonly cacheDir: string | null;
  readonly burnSubtitles: boolean;
  readonly padAfterCueMs: number;
  readonly minGapBetweenCuesMs: number;

  private tempDir: string | null = null;
  private startEpochMs = 0;
  private lastCueEndMs = 0;
  private cues: NarrationCue[] = [];
  private prerendered = new Map<string, CachedClip>();

  constructor(options?: NarratorOptions) {
    this.enabled = options?.enabled ?? process.env.DEMO_VIDEO !== "0";
    const envProvider = (process.env.DEMO_TTS_PROVIDER || "auto") as
      | TtsProvider
      | "auto";
    this.provider = this.enabled
      ? detectTtsProvider(options?.provider ?? envProvider)
      : null;
    this.voice = options?.voice ?? process.env.DEMO_TTS_VOICE;
    this.model = options?.model ?? process.env.DEMO_TTS_MODEL;
    this.useCache = options?.useCache ?? process.env.DEMO_TTS_CACHE !== "0";
    this.cacheDir = this.useCache
      ? path.resolve(
          options?.cacheDir ??
            process.env.DEMO_TTS_CACHE_DIR ??
            path.join(import.meta.dirname, ".tts-cache"),
        )
      : null;
    this.burnSubtitles =
      options?.burnSubtitles ?? process.env.DEMO_BURN_SUBTITLES === "1";
    this.padAfterCueMs = options?.padAfterCueMs ?? 450;
    this.minGapBetweenCuesMs = options?.minGapBetweenCuesMs ?? 250;
  }

  private ensureTempDir(): string {
    if (!this.tempDir) {
      this.tempDir = mkdtempSync(path.join(os.tmpdir(), "demo-narrator-"));
    }
    return this.tempDir;
  }

  private cacheKeyFor(text: string): string {
    if (!this.provider) {
      throw new Error("Narrator provider is not configured");
    }
    const payload = JSON.stringify({
      v: 1,
      provider: this.provider,
      voice: resolveEffectiveVoice(this.provider, this.voice),
      model: resolveEffectiveModel(this.provider, this.model),
      text,
    });
    return createHash("sha256").update(payload).digest("hex").slice(0, 20);
  }

  private async resolveClip(text: string): Promise<CachedClip> {
    if (!this.provider) {
      throw new Error("Narrator provider is not configured");
    }

    const inMemory = this.prerendered.get(text);
    if (inMemory && existsSync(inMemory.audioPath)) {
      return inMemory;
    }

    const tempDir = this.ensureTempDir();

    if (this.cacheDir) {
      mkdirSync(this.cacheDir, { recursive: true });
      const key = this.cacheKeyFor(text);
      const cachedWav = path.join(this.cacheDir, `${this.provider}-${key}.wav`);
      const cachedMeta = path.join(
        this.cacheDir,
        `${this.provider}-${key}.json`,
      );

      if (existsSync(cachedWav) && statSync(cachedWav).size > 0) {
        let durationMs: number | undefined;
        if (existsSync(cachedMeta)) {
          try {
            const parsed = JSON.parse(
              readFileSync(cachedMeta, "utf8"),
            ) as Partial<CacheMetadata>;
            if (
              typeof parsed.durationMs === "number" &&
              Number.isFinite(parsed.durationMs) &&
              parsed.durationMs > 0
            ) {
              durationMs = parsed.durationMs;
            }
          } catch {
            // Fall through to ffprobe
          }
        }
        if (durationMs === undefined) {
          durationMs = probeDurationMs(cachedWav);
        }
        const entry: CachedClip = {
          audioPath: cachedWav,
          durationMs,
          fromCache: true,
        };
        this.prerendered.set(text, entry);
        return entry;
      }

      const tmpWav = path.join(
        this.cacheDir,
        `.${this.provider}-${key}.${process.pid}.tmp.wav`,
      );
      const durationMs = await synthesizeClip(
        text,
        tmpWav,
        this.provider,
        this.voice,
        tempDir,
        this.model,
      );
      renameSync(tmpWav, cachedWav);
      const meta: CacheMetadata = {
        v: 1,
        provider: this.provider,
        voice: resolveEffectiveVoice(this.provider, this.voice),
        model: resolveEffectiveModel(this.provider, this.model),
        text,
        durationMs,
        createdAt: new Date().toISOString(),
      };
      writeFileSync(cachedMeta, JSON.stringify(meta, null, 2) + "\n", "utf8");
      const entry: CachedClip = {
        audioPath: cachedWav,
        durationMs,
        fromCache: false,
      };
      this.prerendered.set(text, entry);
      return entry;
    }

    const uncachedWav = path.join(
      tempDir,
      `clip-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.wav`,
    );
    const durationMs = await synthesizeClip(
      text,
      uncachedWav,
      this.provider,
      this.voice,
      tempDir,
      this.model,
    );
    const entry: CachedClip = {
      audioPath: uncachedWav,
      durationMs,
      fromCache: false,
    };
    this.prerendered.set(text, entry);
    return entry;
  }

  /**
   * Prerenders all narrative lines up front (before video recording starts),
   * reusing cached clips on disk when unchanged so remote TTS providers do not
   * stall recording or re-bill unchanged lines.
   */
  async prerender(texts: readonly string[]): Promise<PrerenderSummary | null> {
    if (!this.enabled || !this.provider) return null;

    const uniqueTexts = Array.from(new Set(texts));
    let cached = 0;
    let synthesized = 0;

    for (const text of uniqueTexts) {
      const clip = await this.resolveClip(text);
      if (clip.fromCache) {
        cached += 1;
      } else {
        synthesized += 1;
      }
    }

    const summary: PrerenderSummary = {
      provider: this.provider,
      total: uniqueTexts.length,
      cached,
      synthesized,
      cacheDir: this.cacheDir,
    };
    console.log(
      `[narrator] Prerendered ${summary.total} cue(s) via ${summary.provider} (${summary.cached} cached, ${summary.synthesized} synthesized)`,
    );
    return summary;
  }

  start(): void {
    if (!this.enabled) return;
    this.ensureTempDir();
    this.startEpochMs = Date.now();
    this.lastCueEndMs = 0;
    this.cues = [];
  }

  private elapsedMs(): number {
    return Math.max(0, Date.now() - this.startEpochMs);
  }

  async pause(page: Page, ms: number): Promise<void> {
    if (!this.enabled || ms <= 0) return;
    await page.waitForTimeout(ms);
  }

  /**
   * Speaks a narration line while holding the current frame for the clip's
   * duration (plus a short breathing pause).
   */
  async say(page: Page, text: string, extraHoldMs = 0): Promise<void> {
    if (!this.enabled || !this.provider) return;

    const cueIndex = this.cues.length + 1;
    const { audioPath, durationMs } = await this.resolveClip(text);

    const earliestStart = this.lastCueEndMs + this.minGapBetweenCuesMs;
    const nowOffset = this.elapsedMs();
    if (earliestStart > nowOffset) {
      await page.waitForTimeout(earliestStart - nowOffset);
    }

    const startMs = this.elapsedMs();
    const endMs = startMs + durationMs;
    this.cues.push({
      index: cueIndex,
      text,
      audioPath,
      startMs,
      durationMs,
      endMs,
    });
    this.lastCueEndMs = endMs;

    await page.waitForTimeout(durationMs + this.padAfterCueMs + extraHoldMs);
  }

  /**
   * Speaks a narration line while executing a UI action. If the UI action
   * finishes before the narration clip completes, waits for the remainder of
   * the clip so the next beat never overlaps.
   */
  async speakDuring<T>(
    page: Page,
    text: string,
    action: () => Promise<T>,
  ): Promise<T> {
    if (!this.enabled || !this.provider) {
      return action();
    }

    const cueIndex = this.cues.length + 1;
    const { audioPath, durationMs } = await this.resolveClip(text);

    const earliestStart = this.lastCueEndMs + this.minGapBetweenCuesMs;
    const nowOffset = this.elapsedMs();
    if (earliestStart > nowOffset) {
      await page.waitForTimeout(earliestStart - nowOffset);
    }

    const startMs = this.elapsedMs();
    const endMs = startMs + durationMs;
    this.cues.push({
      index: cueIndex,
      text,
      audioPath,
      startMs,
      durationMs,
      endMs,
    });
    this.lastCueEndMs = endMs;

    const result = await action();

    const remainingMs = endMs + this.padAfterCueMs - this.elapsedMs();
    if (remainingMs > 0) {
      await page.waitForTimeout(remainingMs);
    }

    return result;
  }

  /**
   * Muxes the raw Playwright video with all timed narration clips and writes
   * the final MP4, SRT, and WebVTT files into `outputDir`.
   */
  composeVideo(
    rawVideoPath: string,
    outputDir: string,
    baseName = "demo",
  ): ComposedVideoResult {
    if (!this.enabled || !this.provider || !this.tempDir) {
      throw new Error("Narrator is not enabled or was not started");
    }
    if (!existsSync(rawVideoPath)) {
      throw new Error(`Recorded Playwright video not found: ${rawVideoPath}`);
    }

    mkdirSync(outputDir, { recursive: true });
    const videoPath = path.join(outputDir, `${baseName}.mp4`);
    const srtPath = path.join(outputDir, `${baseName}.srt`);
    const vttPath = path.join(outputDir, `${baseName}.vtt`);

    writeFileSync(srtPath, buildSrt(this.cues), "utf8");
    writeFileSync(vttPath, buildVtt(this.cues), "utf8");

    const rawVideoDurationMs = probeDurationMs(rawVideoPath);
    const lastAudioEndMs = this.cues.reduce(
      (max, c) => Math.max(max, c.endMs),
      0,
    );
    const tailPadSec = Math.max(
      0.5,
      (lastAudioEndMs + 500 - rawVideoDurationMs) / 1000,
    );

    const mixedAudioPath = path.join(this.tempDir, "narration-mixed.wav");
    if (this.cues.length === 0) {
      execFileSync(
        "ffmpeg",
        [
          "-y",
          "-f",
          "lavfi",
          "-i",
          "anullsrc=r=44100:cl=mono",
          "-t",
          String(rawVideoDurationMs / 1000),
          mixedAudioPath,
        ],
        { stdio: "ignore" },
      );
    } else {
      const audioArgs: string[] = ["-y"];
      const filterParts: string[] = [];
      const mixLabels: string[] = [];

      for (const [i, cue] of this.cues.entries()) {
        audioArgs.push("-i", cue.audioPath);
        const delayMs = Math.max(0, Math.round(cue.startMs));
        filterParts.push(
          `[${i}:a]adelay=${delayMs}|${delayMs},aresample=44100[a${i}]`,
        );
        mixLabels.push(`[a${i}]`);
      }

      filterParts.push(
        `${mixLabels.join("")}amix=inputs=${this.cues.length}:duration=longest:normalize=0,apad=pad_dur=0.5[aout]`,
      );

      audioArgs.push(
        "-filter_complex",
        filterParts.join(";"),
        "-map",
        "[aout]",
        "-ar",
        "44100",
        "-ac",
        "1",
        mixedAudioPath,
      );
      execFileSync("ffmpeg", audioArgs, { stdio: "pipe" });
    }

    const videoFilters: string[] = [
      `tpad=stop_mode=clone:stop_duration=${tailPadSec.toFixed(2)}`,
    ];
    if (this.burnSubtitles && this.cues.length > 0) {
      const escapedSrt = srtPath
        .replace(/\\/g, "\\\\")
        .replace(/:/g, "\\:")
        .replace(/'/g, "\\'");
      const forceStyle =
        "FontName=DejaVu Sans,FontSize=18,PrimaryColour=&H00FFFFFF,BackColour=&H99000000,BorderStyle=4,Outline=0,Shadow=0,MarginV=24";
      videoFilters.push(
        `subtitles='${escapedSrt}':force_style='${forceStyle}'`,
      );
    }

    const muxArgs: string[] = [
      "-y",
      "-i",
      rawVideoPath,
      "-i",
      mixedAudioPath,
    ];
    if (this.cues.length > 0) {
      muxArgs.push("-i", srtPath);
    }
    muxArgs.push(
      "-vf",
      videoFilters.join(","),
      "-map",
      "0:v:0",
      "-map",
      "1:a:0",
    );
    if (this.cues.length > 0) {
      muxArgs.push(
        "-map",
        "2:s:0",
        "-c:s",
        "mov_text",
        "-metadata:s:s:0",
        "language=eng",
      );
    }
    muxArgs.push(
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      "-preset",
      "fast",
      "-crf",
      "22",
      "-c:a",
      "aac",
      "-b:a",
      "128k",
      "-movflags",
      "+faststart",
      videoPath,
    );
    execFileSync("ffmpeg", muxArgs, { stdio: "pipe" });

    const finalDurationSec = probeDurationMs(videoPath) / 1000;
    return {
      videoPath,
      srtPath,
      vttPath,
      provider: this.provider,
      durationSec: finalDurationSec,
      cueCount: this.cues.length,
    };
  }

  cleanup(): void {
    if (this.tempDir) {
      rmSync(this.tempDir, { recursive: true, force: true });
      this.tempDir = null;
    }
  }
}
