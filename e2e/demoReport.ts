import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";

export interface ReportEntry {
  kind: "note" | "command" | "screenshot";
  text: string;
  output?: string;
  imageRelPath?: string;
  alt?: string;
}

export interface ReportSection {
  title: string;
  status: "passed" | "failed" | "running";
  durationMs?: number;
  entries: ReportEntry[];
}

export interface VideoMetadata {
  videoRelPath: string;
  srtRelPath: string;
  vttRelPath: string;
  ttsProvider: string;
  durationSec: number;
  cueCount: number;
}

export interface DemoReportOptions {
  /** Output directory for this report (e.g. `demo/` or `demo/series/01-intro`) */
  demoDir: string;
  /** Root `demo/` directory where shared `demo.css`, `themes.css`, and `theme.js` live */
  demoRoot?: string;
  /** Page `<title>` and `<h1>` */
  title: string;
  /** Project name shown in the footer */
  projectName?: string;
  /** Label shown above logged commands (default: "Executed command:") */
  commandLabel?: string;
  /** Optional path to the app's tokens.css to sync into `<demoRoot>/themes.css` */
  tokensCssPath?: string;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function formatInlineCode(text: string): string {
  return escapeHtml(text).replace(/`([^`]+)`/g, "<code>$1</code>");
}

function toPosixRelPath(fromDir: string, targetFile: string): string {
  return path.relative(fromDir, targetFile).split(path.sep).join("/");
}

export function syncDemoThemesCss(
  demoRoot: string,
  tokensCssPath?: string,
): void {
  if (!tokensCssPath || !existsSync(tokensCssPath)) return;
  mkdirSync(demoRoot, { recursive: true });
  copyFileSync(tokensCssPath, path.join(demoRoot, "themes.css"));
}

export class DemoReport {
  readonly demoDir: string;
  readonly demoRoot: string;
  readonly screenshotsDir: string;
  readonly reportPath: string;
  readonly themesCssHref: string;
  readonly cssHref: string;
  readonly themeJsHref: string;
  readonly title: string;
  readonly projectName: string;
  readonly commandLabel: string;
  readonly tokensCssPath?: string;

  private sections: ReportSection[] = [];
  private activeSection: ReportSection | null = null;
  private screenshotIndex = 0;
  private video: VideoMetadata | null = null;
  private theme: string | undefined = undefined;

  constructor(options: DemoReportOptions) {
    this.demoDir = path.resolve(options.demoDir);
    this.demoRoot = path.resolve(options.demoRoot ?? options.demoDir);
    this.screenshotsDir = path.join(this.demoDir, "screenshots");
    this.reportPath = path.join(this.demoDir, "index.html");
    this.themesCssHref = toPosixRelPath(
      this.demoDir,
      path.join(this.demoRoot, "themes.css"),
    );
    this.cssHref = toPosixRelPath(
      this.demoDir,
      path.join(this.demoRoot, "demo.css"),
    );
    this.themeJsHref = toPosixRelPath(
      this.demoDir,
      path.join(this.demoRoot, "theme.js"),
    );
    this.title = options.title;
    this.projectName = options.projectName ?? "Playwright Demo";
    this.commandLabel = options.commandLabel ?? "Executed command:";
    this.tokensCssPath = options.tokensCssPath;
  }

  init(): void {
    rmSync(this.screenshotsDir, { recursive: true, force: true });
    mkdirSync(this.screenshotsDir, { recursive: true });
    this.video = null;
  }

  setTheme(theme?: string): void {
    this.theme = theme && theme !== "system" ? theme : undefined;
  }

  setVideo(video: VideoMetadata): void {
    this.video = video;
  }

  startSection(title: string): ReportSection {
    const section: ReportSection = {
      title,
      status: "running",
      entries: [],
    };
    this.sections.push(section);
    this.activeSection = section;
    return section;
  }

  endSection(status: "passed" | "failed", durationMs?: number): void {
    if (!this.activeSection) return;
    this.activeSection.status = status;
    this.activeSection.durationMs = durationMs;
    this.activeSection = null;
  }

  log(text: string): void {
    if (!this.activeSection) {
      this.startSection("General");
    }
    this.activeSection!.entries.push({ kind: "note", text });
  }

  logCommand(command: string, output?: string): void {
    if (!this.activeSection) {
      this.startSection("General");
    }
    this.activeSection!.entries.push({
      kind: "command",
      text: command,
      output: output?.trim(),
    });
  }

  async capture(
    page: Page,
    slug: string,
    narrative: string,
    options?: { fullPage?: boolean },
  ): Promise<string> {
    if (!this.activeSection) {
      this.startSection("General");
    }
    this.screenshotIndex += 1;
    const prefix = String(this.screenshotIndex).padStart(2, "0");
    const safeSlug = slug
      .replace(/[^a-zA-Z0-9_-]+/g, "-")
      .replace(/^-|-$/g, "");
    const format = (process.env.DEMO_SCREENSHOT_FORMAT || "webp").trim().toLowerCase() === "png" ? "png" : "webp";
    const maxWidth = Number.parseInt(process.env.DEMO_SCREENSHOT_MAX_WIDTH || "1280", 10);
    const quality = Number.parseInt(process.env.DEMO_SCREENSHOT_QUALITY || "82", 10);
    const filename = `${prefix}-${safeSlug}.${format}`;
    const absPath = path.join(this.screenshotsDir, filename);
    const relPath = `screenshots/${filename}`;

    // Hide the demo cursor overlay during static screenshots so captures stay clean
    await page
      .evaluate(() => {
        const el = document.getElementById("demo-cursor-layer");
        if (el) el.style.display = "none";
      })
      .catch(() => {});

    try {
      if (format === "webp") {
        const pngBuffer = await page.screenshot({
          fullPage: options?.fullPage ?? true,
        });
        const args = [
          "-y", "-hide_banner", "-loglevel", "error",
          "-f", "image2pipe", "-vcodec", "png", "-i", "pipe:0",
        ];
        if (Number.isFinite(maxWidth) && maxWidth > 0) {
          args.push("-vf", `scale='min(${maxWidth},iw)':-1:flags=lanczos`);
        }
        args.push("-c:v", "libwebp", "-quality", String(Number.isFinite(quality) ? quality : 82), "-frames:v", "1", absPath);
        execFileSync("ffmpeg", args, { input: pngBuffer, stdio: ["pipe", "ignore", "pipe"] });
      } else {
        await page.screenshot({
          path: absPath,
          fullPage: options?.fullPage ?? true,
        });
      }
    } finally {
      await page
        .evaluate(() => {
          const el = document.getElementById("demo-cursor-layer");
          if (el) el.style.display = "";
        })
        .catch(() => {});
    }

    this.activeSection!.entries.push({
      kind: "screenshot",
      text: narrative,
      imageRelPath: relPath,
      alt: narrative,
    });

    return absPath;
  }

  write(): string {
    mkdirSync(this.demoDir, { recursive: true });
    syncDemoThemesCss(this.demoRoot, this.tokensCssPath);
    const hasThemesCss = existsSync(path.join(this.demoRoot, "themes.css"));
    const hasThemeJs = existsSync(path.join(this.demoRoot, "theme.js"));

    const now = new Date().toISOString();
    const total = this.sections.length;
    const passed = this.sections.filter((s) => s.status === "passed").length;
    const failed = this.sections.filter((s) => s.status === "failed").length;

    const isSeriesEpisode = this.demoDir.startsWith(
      path.join(this.demoRoot, "series") + path.sep,
    );
    const navHtml = isSeriesEpisode
      ? `<nav class="breadcrumbs"><a href="../../index.html">Suite Overview</a> / <a href="../index.html">Demo Series</a></nav>`
      : `<nav class="breadcrumbs"><a href="series/index.html">Demo Video Series</a></nav>`;

    const metaTags: string[] = [];
    if (this.video) {
      metaTags.push(
        `  <meta name="demo-duration" content="${this.video.durationSec.toFixed(1)}s" />`,
      );
      metaTags.push(
        `  <meta name="demo-tts-provider" content="${escapeHtml(this.video.ttsProvider)}" />`,
      );
      metaTags.push(
        `  <meta name="demo-cue-count" content="${this.video.cueCount}" />`,
      );
    }

    const metaItems: string[] = [
      `<li><strong>Generated:</strong> ${escapeHtml(now)}</li>`,
      `<li><strong>Tests:</strong> ${passed}/${total} passed${failed > 0 ? `, ${failed} failed` : ""}</li>`,
      `<li><strong>Screenshots:</strong> ${this.screenshotIndex}</li>`,
    ];
    if (this.video) {
      metaItems.push(
        `<li><strong>Video:</strong> <a href="${escapeHtml(this.video.videoRelPath)}">${escapeHtml(this.video.videoRelPath)}</a> (${this.video.durationSec.toFixed(1)}s, ${this.video.cueCount} cues via <code>${escapeHtml(this.video.ttsProvider)}</code>)</li>`,
      );
      metaItems.push(
        `<li><strong>Subtitles:</strong> <a href="${escapeHtml(this.video.srtRelPath)}">SRT</a> / <a href="${escapeHtml(this.video.vttRelPath)}">VTT</a></li>`,
      );
    }

    const videoSection = this.video
      ? [
          `    <section class="video-section">`,
          `      <h2>Narrated Video</h2>`,
          `      <video class="video-player" controls preload="metadata" src="${escapeHtml(this.video.videoRelPath)}">`,
          `        <track kind="subtitles" srclang="en" label="English" src="${escapeHtml(this.video.vttRelPath)}" />`,
          `      </video>`,
          `      <p class="video-links">Download: <a href="${escapeHtml(this.video.videoRelPath)}">${escapeHtml(this.video.videoRelPath)}</a> · Subtitles: <a href="${escapeHtml(this.video.srtRelPath)}">${escapeHtml(this.video.srtRelPath)}</a> / <a href="${escapeHtml(this.video.vttRelPath)}">${escapeHtml(this.video.vttRelPath)}</a></p>`,
          `    </section>`,
        ].join("\n")
      : "";

    const sectionBlocks = this.sections.map((section, idx) => {
      const badge =
        section.status === "passed"
          ? "PASS"
          : section.status === "failed"
            ? "FAIL"
            : "RUNNING";
      const duration =
        section.durationMs !== undefined
          ? ` (${(section.durationMs / 1000).toFixed(1)}s)`
          : "";

      const entryHtml = section.entries.map((entry) => {
        if (entry.kind === "note") {
          return `        <p class="report-note">${formatInlineCode(entry.text)}</p>`;
        }
        if (entry.kind === "command") {
          const snippet = entry.output
            ? entry.output.split("\n").slice(0, 16).join("\n")
            : "";
          return [
            `        <div class="command-block">`,
            `          <div class="command-label">${escapeHtml(this.commandLabel)} <code>${escapeHtml(entry.text)}</code></div>`,
            snippet
              ? `          <pre><code>${escapeHtml(snippet)}</code></pre>`
              : "",
            `        </div>`,
          ]
            .filter(Boolean)
            .join("\n");
        }
        if (entry.kind === "screenshot" && entry.imageRelPath) {
          return [
            `        <figure class="screenshot-card">`,
            `          <figcaption>${formatInlineCode(entry.text)}</figcaption>`,
            `          <img src="${escapeHtml(entry.imageRelPath)}" alt="${escapeHtml(entry.alt ?? entry.text)}" loading="lazy" />`,
            `        </figure>`,
          ].join("\n");
        }
        return "";
      });

      return [
        `    <section class="report-section">`,
        `      <h2>${idx + 1}. ${escapeHtml(section.title)} <span class="status-badge ${section.status}">${badge}${escapeHtml(duration)}</span></h2>`,
        entryHtml.filter(Boolean).join("\n"),
        `    </section>`,
      ].join("\n");
    });

    const themeAttr = this.theme
      ? ` data-theme="${escapeHtml(this.theme)}" data-default-theme="${escapeHtml(this.theme)}"`
      : ` data-default-theme="system"`;

    const themePickerHtml = hasThemeJs
      ? `<label class="theme-picker">Theme <select id="demo-theme-select" aria-label="Color theme"></select></label>`
      : "";

    const html = [
      `<!DOCTYPE html>`,
      `<html lang="en"${themeAttr}>`,
      `<head>`,
      `  <meta charset="utf-8" />`,
      `  <meta name="viewport" content="width=device-width, initial-scale=1" />`,
      `  <title>${escapeHtml(this.title)}</title>`,
      ...metaTags,
      hasThemesCss
        ? `  <link rel="stylesheet" href="${escapeHtml(this.themesCssHref)}" />`
        : "",
      `  <link rel="stylesheet" href="${escapeHtml(this.cssHref)}" />`,
      hasThemeJs
        ? `  <script src="${escapeHtml(this.themeJsHref)}"></script>`
        : "",
      `</head>`,
      `<body>`,
      `  <header class="site-header">`,
      `    <div class="site-header-inner">`,
      `      <div class="site-header-top">`,
      `        ${navHtml}`,
      `        ${themePickerHtml}`,
      `      </div>`,
      `      <h1>${escapeHtml(this.title)}</h1>`,
      `      <ul class="meta-list">`,
      ...metaItems.map((item) => `        ${item}`),
      `      </ul>`,
      `    </div>`,
      `  </header>`,
      `  <main>`,
      videoSection,
      ...sectionBlocks,
      `  </main>`,
      `  <footer class="site-footer">Generated by <code>${escapeHtml(this.projectName)}</code> Playwright demo suite.</footer>`,
      `</body>`,
      `</html>`,
      ``,
    ]
      .filter((line) => line !== "")
      .join("\n");

    writeFileSync(this.reportPath, html + "\n", "utf8");
    return this.reportPath;
  }
}
