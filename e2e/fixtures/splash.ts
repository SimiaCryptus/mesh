import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import type { DemoNarrator } from "../narrator";

export interface SplashBranding {
  /** Eyebrow label shown on intro cards, e.g. "MyProject · Studio" */
  brandLabel: string;
  /** Repository or homepage URL shown on outro cards (and encoded in QR) */
  repoUrl: string;
  /** Optional install / launch command shown on outro cards */
  installCmd?: string;
  /** Optional path to a tokens.css file providing --color-* CSS variables */
  tokensCssPath?: string;
}

const FALLBACK_TOKENS_CSS = `
:root {
  --color-canvas: #0f1219;
  --color-surface-0: #0b0e14;
  --color-surface-1: #161b26;
  --color-surface-2: #1f2636;
  --color-text: #e2e8f0;
  --color-text-strong: #f8fafc;
  --color-text-muted: #94a3b8;
  --color-border-subtle: #2b3447;
  --color-brand: #7dd3fc;
  --color-brand-surface: rgba(125, 211, 252, 0.14);
  --color-brand-border: rgba(125, 211, 252, 0.42);
  --color-accent: #c4b5fd;
  --color-accent-surface: rgba(196, 181, 253, 0.14);
  --color-accent-border: rgba(196, 181, 253, 0.42);
}
`;

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

const tokensCssCache = new Map<string, string>();

export function loadTokensCss(tokensCssPath?: string): string {
  if (!tokensCssPath) return FALLBACK_TOKENS_CSS;
  const cached = tokensCssCache.get(tokensCssPath);
  if (cached !== undefined) return cached;
  const css = existsSync(tokensCssPath)
    ? readFileSync(tokensCssPath, "utf8")
    : FALLBACK_TOKENS_CSS;
  tokensCssCache.set(tokensCssPath, css);
  return css;
}

export function resolveEnvTheme(): string | undefined {
  const envTheme = process.env.DEMO_THEME?.trim();
  if (!envTheme || envTheme === "system") return undefined;
  return envTheme;
}

export async function readLivePageTheme(
  page: Page,
): Promise<string | undefined> {
  try {
    const theme = await page.evaluate(() =>
      document.documentElement.getAttribute("data-theme"),
    );
    return theme && theme !== "system" ? theme : undefined;
  } catch {
    return undefined;
  }
}

const qrCache = new Map<string, string>();

export function generateQrSvg(url: string): string {
  const cached = qrCache.get(url);
  if (cached) return cached;
  try {
    const raw = execFileSync("qrencode", ["-t", "SVG", "-m", "2", "-l", "M", url], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    const svg = raw
      .replace(/<\?xml[^>]*\?>\s*/i, "")
      .replace(/<!--[^>]*-->\s*/g, "")
      .replace(/width="[^"]*"\s*height="[^"]*"/, 'width="220" height="220"');
    qrCache.set(url, svg);
    return svg;
  } catch {
    return `<svg width="220" height="220" viewBox="0 0 220 220" xmlns="http://www.w3.org/2000/svg"><rect width="220" height="220" rx="12" fill="#ffffff"/><text x="110" y="114" text-anchor="middle" font-family="monospace" font-size="14" fill="#111827">QR unavailable</text></svg>`;
  }
}

const BASE_SPLASH_STYLES = `
  * { box-sizing: border-box; }
  html, body {
    margin: 0;
    width: 100%;
    height: 100%;
    overflow: hidden;
    background:
      radial-gradient(circle at 18% 20%, color-mix(in oklch, var(--color-brand) 18%, transparent), transparent 46%),
      radial-gradient(circle at 82% 80%, color-mix(in oklch, var(--color-accent) 18%, transparent), transparent 48%),
      var(--color-canvas);
    color: var(--color-text);
    font-family: Inter, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  }
  .grid-bg {
    position: fixed;
    inset: 0;
    background-image:
      linear-gradient(color-mix(in oklch, var(--color-border-subtle) 45%, transparent) 1px, transparent 1px),
      linear-gradient(90deg, color-mix(in oklch, var(--color-border-subtle) 45%, transparent) 1px, transparent 1px);
    background-size: 48px 48px;
    pointer-events: none;
  }
  .stage {
    position: relative;
    z-index: 1;
    width: 100%;
    height: 100%;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 64px;
  }
  .card {
    width: 100%;
    max-width: 1120px;
    background: color-mix(in oklch, var(--color-surface-1) 92%, transparent);
    border: 1px solid var(--color-border-subtle);
    border-radius: 24px;
    padding: 64px 72px;
    box-shadow: 0 32px 96px color-mix(in oklch, var(--color-canvas) 65%, black);
    animation: riseIn 520ms cubic-bezier(0.22, 1, 0.36, 1) both;
  }
  @keyframes riseIn {
    from { opacity: 0; transform: translateY(18px) scale(0.985); }
    to { opacity: 1; transform: translateY(0) scale(1); }
  }
  .eyebrow {
    display: inline-flex;
    align-items: center;
    gap: 12px;
    font-size: 16px;
    font-weight: 600;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: var(--color-brand);
    margin-bottom: 24px;
  }
  .badge {
    background: var(--color-brand-surface);
    border: 1px solid var(--color-brand-border);
    color: var(--color-brand);
    padding: 6px 14px;
    border-radius: 999px;
    font-size: 14px;
    letter-spacing: 0.06em;
  }
  h1 {
    margin: 0 0 20px;
    font-size: 56px;
    line-height: 1.12;
    font-weight: 750;
    letter-spacing: -0.02em;
    color: var(--color-text-strong);
  }
  .subtitle {
    margin: 0 0 34px;
    font-size: 24px;
    line-height: 1.48;
    color: var(--color-text-muted);
    max-width: 860px;
  }
  .chips {
    display: flex;
    flex-wrap: wrap;
    gap: 12px;
  }
  .chip {
    font-family: "Cascadia Code", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    font-size: 17px;
    padding: 10px 18px;
    border-radius: 10px;
    background: var(--color-accent-surface);
    border: 1px solid var(--color-accent-border);
    color: var(--color-accent);
  }
  .outro-grid {
    display: grid;
    grid-template-columns: 1fr auto;
    gap: 56px;
    align-items: center;
  }
  .qr-box {
    background: #ffffff;
    padding: 18px;
    border-radius: 18px;
    border: 1px solid var(--color-border-subtle);
    box-shadow: 0 16px 40px rgba(0, 0, 0, 0.28);
    text-align: center;
  }
  .qr-box svg {
    display: block;
    border-radius: 6px;
  }
  .qr-caption {
    margin-top: 10px;
    font-size: 14px;
    font-weight: 600;
    color: #1f2937;
    letter-spacing: 0.02em;
  }
  .repo-url {
    display: inline-block;
    font-family: "Cascadia Code", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    font-size: 22px;
    color: var(--color-brand);
    margin-bottom: 22px;
  }
  .install-box {
    background: var(--color-surface-0);
    border: 1px solid var(--color-border-subtle);
    border-radius: 12px;
    padding: 16px 20px;
    font-family: "Cascadia Code", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    font-size: 15px;
    color: var(--color-text);
    word-break: break-all;
  }
  .install-label {
    font-family: Inter, system-ui, -apple-system, sans-serif;
    font-size: 13px;
    text-transform: uppercase;
    letter-spacing: 0.08em;
    color: var(--color-text-muted);
    margin-bottom: 8px;
  }
`;

export interface IntroSplashOptions {
  badge?: string;
  title: string;
  subtitle: string;
  commands?: string[];
  theme?: string;
  durationMs?: number;
}

export interface OutroSplashOptions {
  heading?: string;
  subtitle?: string;
  repoUrl?: string;
  installCmd?: string;
  theme?: string;
  durationMs?: number;
}

export function createSplashHelpers(branding: SplashBranding) {
  return {
    async showIntroSplash(
      page: Page,
      narrator: DemoNarrator,
      options: IntroSplashOptions,
    ): Promise<void> {
      if (!narrator.enabled) return;

      const theme = options.theme ?? resolveEnvTheme();
      const themeAttr = theme ? ` data-theme="${escapeHtml(theme)}"` : "";
      const tokensCss = loadTokensCss(branding.tokensCssPath);

      const chipsHtml = (options.commands ?? [])
        .map((cmd) => `<span class="chip">${escapeHtml(cmd)}</span>`)
        .join("");

      const html = `<!DOCTYPE html>
<html lang="en"${themeAttr}>
<head>
  <meta charset="utf-8" />
  <style>${tokensCss}\n${BASE_SPLASH_STYLES}</style>
</head>
<body>
  <div class="grid-bg"></div>
  <div class="stage">
    <div class="card">
      <div class="eyebrow">
        <span>${escapeHtml(branding.brandLabel)}</span>
        ${options.badge ? `<span class="badge">${escapeHtml(options.badge)}</span>` : ""}
      </div>
      <h1>${escapeHtml(options.title)}</h1>
      <p class="subtitle">${escapeHtml(options.subtitle)}</p>
      ${chipsHtml ? `<div class="chips">${chipsHtml}</div>` : ""}
    </div>
  </div>
</body>
</html>`;

      await page.setContent(html, { waitUntil: "load" });
      await narrator.pause(page, options.durationMs ?? 2400);
    },

    async showOutroSplash(
      page: Page,
      narrator: DemoNarrator,
      options?: OutroSplashOptions,
    ): Promise<void> {
      if (!narrator.enabled) return;

      const theme =
        options?.theme ?? (await readLivePageTheme(page)) ?? resolveEnvTheme();
      const themeAttr = theme ? ` data-theme="${escapeHtml(theme)}"` : "";
      const tokensCss = loadTokensCss(branding.tokensCssPath);

      const repoUrl = options?.repoUrl ?? branding.repoUrl;
      const installCmd = options?.installCmd ?? branding.installCmd;
      const qrSvg = generateQrSvg(repoUrl);

      const installBlock = installCmd
        ? `<div class="install-box">
            <div class="install-label">Quick Start</div>
            <code>${escapeHtml(installCmd)}</code>
          </div>`
        : "";

      const html = `<!DOCTYPE html>
<html lang="en"${themeAttr}>
<head>
  <meta charset="utf-8" />
  <style>${tokensCss}\n${BASE_SPLASH_STYLES}</style>
</head>
<body>
  <div class="grid-bg"></div>
  <div class="stage">
    <div class="card">
      <div class="outro-grid">
        <div>
          <div class="eyebrow">
            <span>Open Source · ${escapeHtml(branding.brandLabel)}</span>
            <span class="badge">Try It Today</span>
          </div>
          <h1>${escapeHtml(options?.heading ?? `Explore ${branding.brandLabel}`)}</h1>
          <p class="subtitle">${escapeHtml(options?.subtitle ?? "Scan the QR code or visit the repository to try it locally and contribute.")}</p>
          <div class="repo-url">${escapeHtml(repoUrl.replace(/^https?:\/\//, ""))}</div>
          ${installBlock}
        </div>
        <div class="qr-box">
          ${qrSvg}
          <div class="qr-caption">Scan for Repository</div>
        </div>
      </div>
    </div>
  </div>
</body>
</html>`;

      await page.setContent(html, { waitUntil: "load" });
      await narrator.pause(page, options?.durationMs ?? 3800);
    },
  };
}
