import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

// Customize these constants for your subproject.
const PROJECT_NAME = "mesh";
const REPO_ROOT = path.resolve(import.meta.dirname, "..");
const DEMO_ROOT = path.join(REPO_ROOT, "demo");
const SERIES_DIR = path.join(DEMO_ROOT, "series");
// Optional: point to your app's ThemeCAD / OKLCH tokens.css to sync into demo/themes.css
const TOKENS_CSS_PATH: string | undefined = undefined;

function syncThemesCss(): void {
  if (!TOKENS_CSS_PATH || !existsSync(TOKENS_CSS_PATH)) return;
  mkdirSync(DEMO_ROOT, { recursive: true });
  copyFileSync(TOKENS_CSS_PATH, path.join(DEMO_ROOT, "themes.css"));
}

function resolveDefaultTheme(): string | undefined {
  const envTheme = process.env.DEMO_THEME?.trim();
  if (!envTheme || envTheme === "system") return undefined;
  return envTheme;
}

interface EpisodeRow {
  slug: string;
  title: string;
  duration?: string;
  provider?: string;
  hasVideo: boolean;
  hasSrt: boolean;
  hasVtt: boolean;
  hasReport: boolean;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function unescapeHtml(text: string): string {
  return text
    .replace(/&quot;/g, '"')
    .replace(/&gt;/g, ">")
    .replace(/&lt;/g, "<")
    .replace(/&amp;/g, "&");
}

function parseMeta(html: string, name: string): string | undefined {
  const m = html.match(
    new RegExp(`<meta\\s+name="${name}"\\s+content="([^"]+)"`, "i"),
  );
  return m ? unescapeHtml(m[1]) : undefined;
}

function parseTitle(html: string, fallback: string): string {
  const m = html.match(/<title>([^<]+)<\/title>/i);
  return m ? unescapeHtml(m[1].trim()) : fallback;
}

export function buildSeriesIndex(): string {
  if (!existsSync(SERIES_DIR)) {
    throw new Error(`Series directory does not exist: ${SERIES_DIR}`);
  }
  syncThemesCss();
  const hasThemesCss = existsSync(path.join(DEMO_ROOT, "themes.css"));
  const hasThemeJs = existsSync(path.join(DEMO_ROOT, "theme.js"));
  const hasOverview = existsSync(path.join(DEMO_ROOT, "index.html"));

  const dirs = readdirSync(SERIES_DIR, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();

  const rows: EpisodeRow[] = dirs.map((slug) => {
    const epDir = path.join(SERIES_DIR, slug);
    const reportPath = path.join(epDir, "index.html");
    const reportHtml = existsSync(reportPath)
      ? readFileSync(reportPath, "utf8")
      : "";
    return {
      slug,
      title: parseTitle(reportHtml, slug),
      duration: parseMeta(reportHtml, "demo-duration"),
      provider: parseMeta(reportHtml, "demo-tts-provider"),
      hasVideo: existsSync(path.join(epDir, "video.mp4")),
      hasSrt: existsSync(path.join(epDir, "video.srt")),
      hasVtt: existsSync(path.join(epDir, "video.vtt")),
      hasReport: existsSync(reportPath),
    };
  });

  const now = new Date().toISOString();

  const tableRows = rows.map((row) => {
    const videoCell = row.hasVideo
      ? `<a href="${escapeHtml(row.slug)}/video.mp4">video.mp4</a>`
      : `<em>not recorded</em>`;
    const subs: string[] = [];
    if (row.hasSrt) {
      subs.push(`<a href="${escapeHtml(row.slug)}/video.srt">SRT</a>`);
    }
    if (row.hasVtt) {
      subs.push(`<a href="${escapeHtml(row.slug)}/video.vtt">VTT</a>`);
    }
    const reportCell = row.hasReport
      ? `<a href="${escapeHtml(row.slug)}/index.html">Walkthrough</a>`
      : "—";

    return [
      `          <tr>`,
      `            <td><a href="#${escapeHtml(row.slug)}"><strong>${escapeHtml(row.title)}</strong></a></td>`,
      `            <td>${escapeHtml(row.duration ?? "—")}</td>`,
      `            <td>${videoCell}</td>`,
      `            <td>${subs.length > 0 ? subs.join(" / ") : "—"}</td>`,
      `            <td>${reportCell}</td>`,
      `          </tr>`,
    ].join("\n");
  });

  const episodeCards = rows.map((row) => {
    const videoHtml = row.hasVideo
      ? [
          `      <video class="video-player" controls preload="metadata" src="${escapeHtml(row.slug)}/video.mp4">`,
          row.hasVtt
            ? `        <track kind="subtitles" srclang="en" label="English" src="${escapeHtml(row.slug)}/video.vtt" />`
            : "",
          `      </video>`,
        ]
          .filter(Boolean)
          .join("\n")
      : "";

    const footerLinks: string[] = [];
    if (row.hasReport) {
      footerLinks.push(
        `<a href="${escapeHtml(row.slug)}/index.html">Full walkthrough &amp; screenshots</a>`,
      );
    }
    if (row.hasVideo) {
      footerLinks.push(
        `<a href="${escapeHtml(row.slug)}/video.mp4">Download MP4</a>`,
      );
    }
    if (row.hasSrt) {
      footerLinks.push(`<a href="${escapeHtml(row.slug)}/video.srt">SRT</a>`);
    }
    if (row.hasVtt) {
      footerLinks.push(`<a href="${escapeHtml(row.slug)}/video.vtt">VTT</a>`);
    }

    return [
      `    <article class="episode-card" id="${escapeHtml(row.slug)}">`,
      `      <h2>${escapeHtml(row.title)}</h2>`,
      videoHtml,
      footerLinks.length > 0
        ? `      <p class="episode-card-footer">${footerLinks.join(" · ")}</p>`
        : "",
      `    </article>`,
    ]
      .filter(Boolean)
      .join("\n");
  });

  const defaultTheme = resolveDefaultTheme();
  const themeAttr = defaultTheme
    ? ` data-theme="${escapeHtml(defaultTheme)}" data-default-theme="${escapeHtml(defaultTheme)}"`
    : ` data-default-theme="system"`;

  const html = [
    `<!DOCTYPE html>`,
    `<html lang="en"${themeAttr}>`,
    `<head>`,
    `  <meta charset="utf-8" />`,
    `  <meta name="viewport" content="width=device-width, initial-scale=1" />`,
    `  <title>${escapeHtml(PROJECT_NAME)} Narrated Demo Video Series</title>`,
    hasThemesCss ? `  <link rel="stylesheet" href="../themes.css" />` : "",
    `  <link rel="stylesheet" href="../demo.css" />`,
    hasThemeJs ? `  <script src="../theme.js"></script>` : "",
    `</head>`,
    `<body>`,
    `  <header class="site-header">`,
    `    <div class="site-header-inner">`,
    `      <div class="site-header-top">`,
    hasOverview
      ? `        <nav class="breadcrumbs"><a href="../index.html">Suite Overview</a> / Demo Series</nav>`
      : `        <nav class="breadcrumbs">Demo Series</nav>`,
    hasThemeJs
      ? `        <label class="theme-picker">Theme <select id="demo-theme-select" aria-label="Color theme"></select></label>`
      : "",
    `      </div>`,
    `      <h1><code>${escapeHtml(PROJECT_NAME)}</code> Narrated Demo Video Series</h1>`,
    `      <ul class="meta-list">`,
    `        <li><strong>Generated:</strong> ${escapeHtml(now)}</li>`,
    `        <li><strong>Episodes:</strong> ${rows.length}</li>`,
    hasOverview
      ? `        <li><strong>Suite Overview:</strong> <a href="../index.html">Overview Report</a> · <a href="../demo.mp4">demo.mp4</a></li>`
      : "",
    `      </ul>`,
    `    </div>`,
    `  </header>`,
    `  <main>`,
    `    <section>`,
    `      <h2>Episodes</h2>`,
    `      <table class="episode-table">`,
    `        <thead>`,
    `          <tr>`,
    `            <th>Episode</th>`,
    `            <th>Duration</th>`,
    `            <th>Video</th>`,
    `            <th>Subtitles</th>`,
    `            <th>Walkthrough</th>`,
    `          </tr>`,
    `        </thead>`,
    `        <tbody>`,
    ...tableRows,
    `        </tbody>`,
    `      </table>`,
    `    </section>`,
    `    <section>`,
    ...episodeCards,
    `    </section>`,
    `  </main>`,
    `  <footer class="site-footer">Generated by <code>${escapeHtml(PROJECT_NAME)}</code> Playwright demo suite. Style persistently in <code>demo/demo.css</code>.</footer>`,
    `</body>`,
    `</html>`,
    ``,
  ]
    .filter((line) => line !== "")
    .join("\n");

  const outPath = path.join(SERIES_DIR, "index.html");
  writeFileSync(outPath, html, "utf8");
  console.log(`[series] Wrote ${outPath} (${rows.length} episode(s))`);
  return outPath;
}

if (import.meta.main) {
  buildSeriesIndex();
}
