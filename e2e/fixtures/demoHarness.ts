import { createServer, type Server } from "node:http";
import { existsSync, readFileSync, statSync } from "node:fs";
import type { AddressInfo } from "node:net";
import path from "node:path";
import type { Page } from "@playwright/test";
import { DemoReport } from "../demoReport";
import { DemoNarrator } from "../narrator";
import { createSplashHelpers } from "./splash";
import {
  demoClick,
  demoSelect,
  demoType,
  installDemoCursor,
} from "./uiMotion";

export { demoClick, demoSelect, demoType, installDemoCursor };

const PROJECT_NAME = "mesh";
const REPO_ROOT = path.resolve(import.meta.dirname, "..", "..");
const MATH_ROOT = path.resolve(REPO_ROOT, "..", "..");
export const DEMO_ROOT = path.join(REPO_ROOT, "demo");
export const SERIES_DIR = path.join(DEMO_ROOT, "series");

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webp": "image/webp",
  ".jpg": "image/jpeg",
  ".wasm": "application/wasm",
  ".stl": "model/stl",
  ".txt": "text/plain; charset=utf-8",
};

const splash = createSplashHelpers({
  brandLabel: "Constrained Mesh Enclosure Lab",
  repoUrl: "https://math.cognotik.com/experiments/mesh/index.html",
  installCmd: "cd experiments/mesh && python3 -m http.server 8080",
});

export const { showIntroSplash, showOutroSplash } = splash;

interface StaticServer {
  url: string;
  stop: () => Promise<void>;
}

async function startStaticAppServer(): Promise<StaticServer> {
  const server: Server = createServer((req, res) => {
    const rawUrl = req.url ?? "/";
    const pathname = decodeURIComponent(rawUrl.split("?")[0] ?? "/");
    const rel =
      pathname === "/"
        ? "experiments/mesh/index.html"
        : pathname.replace(/^\/+/, "");
    let filePath = path.resolve(MATH_ROOT, rel);

    if (!filePath.startsWith(MATH_ROOT)) {
      res.writeHead(403);
      res.end("Forbidden");
      return;
    }

    if (existsSync(filePath) && statSync(filePath).isDirectory()) {
      filePath = path.join(filePath, "index.html");
    }

    if (!existsSync(filePath) || !statSync(filePath).isFile()) {
      res.writeHead(404);
      res.end(`Not found: ${pathname}`);
      return;
    }

    const ext = path.extname(filePath).toLowerCase();
    const contentType = MIME_TYPES[ext] ?? "application/octet-stream";
    const body = readFileSync(filePath);
    res.writeHead(200, {
      "Content-Type": contentType,
      "Cache-Control": "no-store",
    });
    res.end(body);
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });

  const addr = server.address() as AddressInfo;
  const url = `http://127.0.0.1:${addr.port}/experiments/mesh/index.html`;

  return {
    url,
    stop: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
      }),
  };
}

/**
 * Wait two animation frames so the canvas has rendered the latest state.
 */
export async function waitForRender(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
}

/**
 * Wait until the revamped Mesh Enclosure Lab shell and initial simulation
 * state are fully booted and rendered.
 */
export async function waitForAppReady(page: Page): Promise<void> {
  await page.locator("#c").waitFor({ state: "visible" });
  await page.locator("#btn-settings").waitFor({ state: "visible" });
  await page.waitForFunction(() => {
    const tel = document.getElementById("telemetry")?.textContent ?? "";
    const rows = document.querySelectorAll("#metrics > div").length;
    return /step\s+\d+/i.test(tel) && rows > 0;
  });
  await waitForRender(page);
}

export type SettingsTabId =
  | "tab-sim"
  | "tab-geo"
  | "tab-analysis"
  | "tab-vis"
  | "tab-about";

/**
 * Return whether the centralized `.exp-settings-popup` (`#panel`) is currently open.
 */
export async function isSettingsOpen(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    const panel = document.getElementById("panel");
    return Boolean(panel && !panel.hidden);
  });
}

/**
 * Open the centralized `.exp-settings-popup`, optionally docking it to the right side.
 */
export async function openSettings(
  page: Page,
  paced: boolean,
  options: { dock?: boolean; pauseAfterMs?: number } = {},
): Promise<void> {
  const { dock = false, pauseAfterMs = 220 } = options;
  if (!(await isSettingsOpen(page))) {
    await demoClick(page, page.locator("#btn-settings"), paced, pauseAfterMs);
    await page.locator("#panel").waitFor({ state: "visible" });
  }
  if (dock) {
    await dockSettings(page, true, paced, pauseAfterMs);
  }
  await waitForRender(page);
}

/**
 * Close the centralized `.exp-settings-popup` if it is currently open.
 */
export async function closeSettings(
  page: Page,
  paced: boolean,
  pauseAfterMs = 200,
): Promise<void> {
  if (await isSettingsOpen(page)) {
    await demoClick(
      page,
      page.locator("#btn-close-settings"),
      paced,
      pauseAfterMs,
    );
    await page.locator("#panel").waitFor({ state: "hidden" });
    await waitForRender(page);
  }
}

/**
 * Toggle whether `.exp-settings-popup` is docked to the right split pane.
 */
export async function dockSettings(
  page: Page,
  docked: boolean,
  paced: boolean,
  pauseAfterMs = 220,
): Promise<void> {
  if (docked && !(await isSettingsOpen(page))) {
    await openSettings(page, paced, { dock: false, pauseAfterMs });
  }
  const curDock = await page.locator("#app").getAttribute("data-dock");
  const isDocked = curDock === "right" || curDock === "left";
  if (isDocked !== docked) {
    await demoClick(page, page.locator("#btn-dock"), paced, pauseAfterMs);
    await waitForRender(page);
  }
}

/**
 * Ensure the Settings popup is open and switch to the given `[role="tab"]`.
 */
export async function selectSettingsTab(
  page: Page,
  tabId: SettingsTabId,
  paced: boolean,
  pauseAfterMs = 220,
): Promise<void> {
  if (!(await isSettingsOpen(page))) {
    await openSettings(page, paced, { pauseAfterMs });
  }
  const tab = page.locator(`#${tabId}`);
  const selected = await tab.getAttribute("aria-selected");
  if (selected !== "true") {
    await demoClick(page, tab, paced, pauseAfterMs);
    await waitForRender(page);
  }
}

/**
 * Expand a collapsible `<details class="exp-section" data-section-id="...">` if collapsed.
 */
export async function expandSection(
  page: Page,
  sectionId: string,
  paced: boolean,
  pauseAfterMs = 200,
): Promise<void> {
  const details = page.locator(
    `details.exp-section[data-section-id="${sectionId}"]`,
  );
  const isOpen = await details.evaluate((el) => (el as HTMLDetailsElement).open);
  if (!isOpen) {
    await demoClick(
      page,
      details.locator(":scope > summary"),
      paced,
      pauseAfterMs,
    );
    await waitForRender(page);
  }
}

/**
 * Ensure a control inside (or outside) the Settings popup is visible by opening
 * Settings, activating its owning `[role="tabpanel"]`, expanding any collapsed
 * `<details class="exp-section">`, and scrolling it into view.
 */
export async function ensureControlVisible(
  page: Page,
  selector: string,
  paced: boolean,
): Promise<void> {
  const info = await page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    const inPopup = Boolean(el.closest(".exp-settings-popup"));
    const tabPanel = el.closest('[role="tabpanel"]');
    const tabId = tabPanel?.getAttribute("aria-labelledby") ?? null;
    const section = el.closest("details.exp-section") as HTMLDetailsElement | null;
    const sectionId = section?.dataset.sectionId ?? null;
    const sectionOpen = section ? section.open : true;
    return { inPopup, tabId, sectionId, sectionOpen };
  }, selector);

  if (info?.inPopup) {
    if (!(await isSettingsOpen(page))) {
      await openSettings(page, paced);
    }
    if (info.tabId) {
      await selectSettingsTab(page, info.tabId as SettingsTabId, paced);
    }
    if (info.sectionId && !info.sectionOpen) {
      await expandSection(page, info.sectionId, paced);
    }
  }

  await page.locator(selector).scrollIntoViewIfNeeded();
}

/**
 * Read the live `#telemetry` string from the floating `.exp-hud` bar.
 */
export async function readTelemetry(page: Page): Promise<string> {
  return (await page.locator("#telemetry").textContent())?.trim() ?? "";
}

/**
 * Parse the live `#metrics` panel rows into a key -> value string map.
 */
export async function readMetrics(page: Page): Promise<Record<string, string>> {
  return page.evaluate(() => {
    const out: Record<string, string> = {};
    document.querySelectorAll("#metrics > div").forEach((row) => {
      const k = row.querySelector("span")?.textContent?.trim();
      const v = row.querySelector("b")?.textContent?.trim();
      if (k && v !== undefined) out[k] = v;
    });
    return out;
  });
}

/**
 * Return the current optimization step count from `#metrics`.
 */
export async function readStepCount(page: Page): Promise<number> {
  const m = await readMetrics(page);
  const raw = m["Step / rejects"] ?? "0 / 0";
  return parseInt(raw.split("/")[0]?.trim() ?? "0", 10) || 0;
}

/**
 * Wait until the lab has completed at least `minSteps` total steps.
 */
export async function waitForStepCount(
  page: Page,
  minSteps: number,
  timeoutMs = 30000,
): Promise<number> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const cur = await readStepCount(page);
    if (cur >= minSteps) return cur;
    await page.waitForTimeout(60);
  }
  throw new Error(`Timed out waiting for step count >= ${minSteps}`);
}

/**
 * Click Run, let the optimizer advance by `deltaSteps`, then click Pause.
 */
export async function runForSteps(
  page: Page,
  deltaSteps: number,
  paced: boolean,
  pauseAfterMs = 250,
): Promise<number> {
  const start = await readStepCount(page);
  const runBtn = page.locator("#run");
  const label = (await runBtn.textContent()) ?? "";
  if (!label.includes("Pause")) {
    await demoClick(page, runBtn, paced, 150);
  }
  const reached = await waitForStepCount(page, start + deltaSteps);
  const labelNow = (await runBtn.textContent()) ?? "";
  if (labelNow.includes("Pause")) {
    await demoClick(page, runBtn, paced, pauseAfterMs);
  }
  await waitForRender(page);
  return reached;
}

export type WeightKey = "area" | "vol" | "fit" | "len" | "ang" | "smooth";

const WEIGHT_INDEX: Record<WeightKey, number> = {
  area: 1,
  vol: 2,
  fit: 3,
  len: 4,
  ang: 5,
  smooth: 6,
};

export function weightSliderSelector(key: WeightKey): string {
  return `#weights label:nth-of-type(${WEIGHT_INDEX[key]}) input[type="range"]`;
}

/**
 * Smoothly animate a range slider (`<input type="range">`) to `targetValue`,
 * moving the visible cursor along the track when `paced` is true.
 */
export async function demoSweepSlider(
  page: Page,
  selector: string,
  targetValue: number,
  paced: boolean,
  options: { steps?: number; durationMs?: number; pauseAfterMs?: number } = {},
): Promise<void> {
  const { steps = 16, durationMs = 550, pauseAfterMs = 200 } = options;
  await ensureControlVisible(page, selector, paced);
  const slider = page.locator(selector);

  const meta = await slider.evaluate((el) => {
    const input = el as HTMLInputElement;
    return {
      min: parseFloat(input.min || "0"),
      max: parseFloat(input.max || "1"),
      cur: parseFloat(input.value || "0"),
    };
  });

  if (!paced) {
    await slider.evaluate((el, val) => {
      const input = el as HTMLInputElement;
      input.value = String(val);
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new Event("change", { bubbles: true }));
    }, targetValue);
    await waitForRender(page);
    return;
  }

  const box = await slider.boundingBox();
  const fracFor = (v: number) =>
    meta.max === meta.min
      ? 0.5
      : Math.max(0, Math.min(1, (v - meta.min) / (meta.max - meta.min)));

  if (box) {
    const startX = box.x + 8 + (box.width - 16) * fracFor(meta.cur);
    const y = box.y + box.height / 2;
    await page.mouse.move(startX, y, { steps: 10 });
    await page.waitForTimeout(60);
  }

  const stepDelay = Math.max(16, Math.round(durationMs / steps));
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const val = meta.cur + (targetValue - meta.cur) * t;
    if (box) {
      const x = box.x + 8 + (box.width - 16) * fracFor(val);
      const y = box.y + box.height / 2;
      await page.mouse.move(x, y, { steps: 1 });
    }
    await slider.evaluate((el, v) => {
      const input = el as HTMLInputElement;
      input.value = String(v);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    }, val);
    await page.waitForTimeout(stepDelay);
  }

  await slider.evaluate((el, v) => {
    const input = el as HTMLInputElement;
    input.value = String(v);
    input.dispatchEvent(new Event("change", { bubbles: true }));
  }, targetValue);
  await waitForRender(page);
  await page.waitForTimeout(pauseAfterMs);
}

/**
 * Convenience wrapper to adjust one of the six energy weight sliders.
 */
export async function demoSetWeight(
  page: Page,
  key: WeightKey,
  targetValue: number,
  paced: boolean,
  options: { steps?: number; durationMs?: number; pauseAfterMs?: number } = {},
): Promise<void> {
  await demoSweepSlider(page, weightSliderSelector(key), targetValue, paced, options);
}

/**
 * Set a numeric input (`#lr`, `#spf`, `#fitR`, `#vstar`) and fire `change`.
 */
export async function demoSetNumber(
  page: Page,
  selector: string,
  value: number | string,
  paced: boolean,
  pauseAfterMs = 200,
): Promise<void> {
  await ensureControlVisible(page, selector, paced);
  const input = page.locator(selector);
  if (paced) {
    await demoType(page, input, String(value), true, pauseAfterMs);
    await input.evaluate((el) => {
      el.dispatchEvent(new Event("change", { bubbles: true }));
    });
  } else {
    await input.fill(String(value));
    await input.dispatchEvent("change");
  }
  await waitForRender(page);
}

/**
 * Toggle a checkbox to a desired boolean state using `demoClick`.
 */
export async function demoSetCheckbox(
  page: Page,
  selector: string,
  checked: boolean,
  paced: boolean,
  pauseAfterMs = 220,
): Promise<void> {
  await ensureControlVisible(page, selector, paced);
  const input = page.locator(selector);
  const current = await input.isChecked();
  if (current !== checked) {
    await demoClick(page, input, paced, pauseAfterMs);
    await waitForRender(page);
  }
}

/**
 * Smoothly drag across `#c` to orbit the 3D wireframe camera.
 */
export async function demoOrbit(
  page: Page,
  fromFx: number,
  fromFy: number,
  toFx: number,
  toFy: number,
  paced: boolean,
  pauseAfterMs = 280,
): Promise<void> {
  const box = await page.locator("#c").boundingBox();
  if (!box) throw new Error("#c canvas not visible");
  const x0 = box.x + box.width * fromFx;
  const y0 = box.y + box.height * fromFy;
  const x1 = box.x + box.width * toFx;
  const y1 = box.y + box.height * toFy;

  await page.mouse.move(x0, y0, { steps: paced ? 12 : 1 });
  await page.mouse.down();
  await page.mouse.move(x1, y1, { steps: paced ? 24 : 4 });
  await page.mouse.up();
  await waitForRender(page);
  if (paced) {
    await page.waitForTimeout(pauseAfterMs);
  }
}

/**
 * Smoothly zoom the 3D viewport `#c` using wheel events (negative deltaY zooms in).
 */
export async function demoZoom(
  page: Page,
  totalDeltaY: number,
  paced: boolean,
  pauseAfterMs = 220,
): Promise<void> {
  const box = await page.locator("#c").boundingBox();
  if (!box) throw new Error("#c canvas not visible");
  const cx = box.x + box.width * 0.5;
  const cy = box.y + box.height * 0.5;
  await page.mouse.move(cx, cy, { steps: paced ? 10 : 1 });
  const ticks = paced ? 10 : 1;
  for (let i = 0; i < ticks; i++) {
    await page.mouse.wheel(0, totalDeltaY / ticks);
    if (paced) await page.waitForTimeout(35);
  }
  await waitForRender(page);
  if (paced) {
    await page.waitForTimeout(pauseAfterMs);
  }
}

/**
 * Generate a closed, outward-oriented ASCII STL of an elongated rectangular
 * prism (2.4 × 1.0 × 0.8) so Episode 5 can test STL import deterministically
 * without relying on external CAD files.
 */
export function createSampleBoxSTL(): Buffer {
  const hx = 1.2;
  const hy = 0.5;
  const hz = 0.45;
  const v: [number, number, number][] = [
    [-hx, -hy, -hz], // 0
    [hx, -hy, -hz], // 1
    [hx, hy, -hz], // 2
    [-hx, hy, -hz], // 3
    [-hx, -hy, hz], // 4
    [hx, -hy, hz], // 5
    [hx, hy, hz], // 6
    [-hx, hy, hz], // 7
  ];
  const tris: [number, number, number, [number, number, number]][] = [
    // +Z
    [4, 5, 6, [0, 0, 1]],
    [4, 6, 7, [0, 0, 1]],
    // -Z
    [0, 2, 1, [0, 0, -1]],
    [0, 3, 2, [0, 0, -1]],
    // +X
    [1, 2, 6, [1, 0, 0]],
    [1, 6, 5, [1, 0, 0]],
    // -X
    [0, 4, 7, [-1, 0, 0]],
    [0, 7, 3, [-1, 0, 0]],
    // +Y
    [3, 7, 6, [0, 1, 0]],
    [3, 6, 2, [0, 1, 0]],
    // -Y
    [0, 1, 5, [0, -1, 0]],
    [0, 5, 4, [0, -1, 0]],
  ];

  const lines = ["solid beam_bar"];
  for (const [a, b, c, n] of tris) {
    lines.push(`  facet normal ${n[0]} ${n[1]} ${n[2]}`);
    lines.push("    outer loop");
    for (const idx of [a, b, c]) {
      const p = v[idx];
      lines.push(`      vertex ${p[0]} ${p[1]} ${p[2]}`);
    }
    lines.push("    endloop");
    lines.push("  endfacet");
  }
  lines.push("endsolid beam_bar");
  return Buffer.from(lines.join("\n"), "utf8");
}

export interface EpisodeContext {
  slug: string;
  title: string;
  appUrl: string;
  demo: DemoReport;
  narrator: DemoNarrator;
  stopAll: (passed: boolean, rawVideoPath?: string) => Promise<void>;
}

export async function setupEpisode(options: {
  slug: string;
  title: string;
  narrationLines: readonly string[];
}): Promise<EpisodeContext> {
  const episodeDir = path.join(SERIES_DIR, options.slug);
  const demo = new DemoReport({
    demoDir: episodeDir,
    demoRoot: DEMO_ROOT,
    title: options.title,
    projectName: PROJECT_NAME,
  });
  const narrator = new DemoNarrator();

  demo.init();
  await narrator.prerender(options.narrationLines);

  if (process.env.DEMO_THEME?.trim()) {
    demo.setTheme(process.env.DEMO_THEME.trim());
  }

  const server = await startStaticAppServer();

  return {
    slug: options.slug,
    title: options.title,
    appUrl: server.url,
    demo,
    narrator,
    stopAll: async (passed: boolean, rawVideoPath?: string) => {
      try {
        if (passed && narrator.enabled && rawVideoPath) {
          const composed = narrator.composeVideo(
            rawVideoPath,
            demo.demoDir,
            "video",
          );
          demo.setVideo({
            videoRelPath: path.basename(composed.videoPath),
            srtRelPath: path.basename(composed.srtPath),
            vttRelPath: path.basename(composed.vttPath),
            ttsProvider: composed.provider,
            durationSec: composed.durationSec,
            cueCount: composed.cueCount,
          });
        }
      } finally {
        narrator.cleanup();
        demo.write();
        await server.stop();
      }
    },
  };
}
