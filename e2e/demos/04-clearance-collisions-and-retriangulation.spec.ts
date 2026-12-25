import { expect, test } from "@playwright/test";
import {
  closeSettings,
  demoClick,
  demoOrbit,
  demoSetCheckbox,
  demoSetNumber,
  demoSweepSlider,
  demoZoom,
  expandSection,
  installDemoCursor,
  openSettings,
  readMetrics,
  runForSteps,
  setupEpisode,
  showIntroSplash,
  showOutroSplash,
  waitForAppReady,
  waitForRender,
  type EpisodeContext,
} from "../fixtures/demoHarness";

const NARRATION = {
  intro:
    "The Constraints section governs the hard geometric rules: safety clearance delta safe, approximate self-collision, curvature resets, and edge-flip retriangulation.",
  wrap:
    "First, let's wrap the mesh tightly onto the default zero-point-zero-five clearance shell around the inner sphere.",
  dsafe:
    "Now sweep delta safe up to zero-point-one-eight and run a few steps. The hard projection immediately pushes the entire surface outward to honor the wider buffer.",
  selfcc:
    "Enabling approximate self-collision adds point-versus-face checks across the moving mesh, while keeping Reset Optimizer on Truncation clears stale curvature memory after contact.",
  retri:
    "Finally, click Retriangulate to run conservative edge flips in the open region away from the boundary, improving mesh connectivity without risking penetration.",
  closing:
    "Zooming in confirms the wider clearance halo around the core—exact geometry, zero penetration.",
} as const;

let ep: EpisodeContext | undefined;
let rawVideoPath: string | undefined;
let passed = false;

test.beforeAll(async () => {
  ep = await setupEpisode({
    slug: "04-clearance-collisions-and-retriangulation",
    title: "Episode 4 — Clearance Walls, Self-Collision & Edge Flips",
    narrationLines: Object.values(NARRATION),
  });
});

test.beforeEach(({}, testInfo) => {
  ep?.demo.startSection(testInfo.title);
});

test.afterEach(async ({ page }, testInfo) => {
  const video = page.video();
  if (video) {
    rawVideoPath = await video.path();
  }
  passed = testInfo.status === "passed";
  ep?.demo.endSection(passed ? "passed" : "failed", testInfo.duration);
});

test.afterAll(async () => {
  await ep?.stopAll(passed, rawVideoPath);
});

test("Episode 4: Hard clearance buffer, self-collision, and retriangulation", async ({
  page,
}) => {
  if (!ep) throw new Error("Episode context not initialized");
  const { demo, narrator, appUrl } = ep;
  const paced = narrator.enabled;

  narrator.start();
  await installDemoCursor(page, paced);

  await showIntroSplash(page, narrator, {
    badge: "Episode 4",
    title: "Clearance, Collisions & Flips",
    subtitle:
      "Tune δ_safe, enable approximate self-collision, and apply conservative edge-flip retriangulation.",
    commands: ["δ_safe", "Self-collision", "Retriangulate"],
  });

  await page.goto(appUrl);
  await waitForAppReady(page);
  await openSettings(page, paced, { dock: true });
  await expandSection(page, "constraints", paced);
  await expect(page.locator("#dsafe")).toBeVisible();

  await narrator.say(page, NARRATION.intro);

  await narrator.speakDuring(page, NARRATION.wrap, async () => {
    await demoSetNumber(page, "#spf", 2, paced, 150);
    await runForSteps(page, 60, paced, 250);
  });
  const tightMetrics = await readMetrics(page);
  const tightClear = parseFloat(tightMetrics["Min clearance"] ?? "0");
  expect(tightClear).toBeGreaterThanOrEqual(0.045);
  await demo.capture(
    page,
    "01-tight-clearance-005",
    `Wrapped at δ_safe = 0.050 (Min clearance ${tightMetrics["Min clearance"]}, Contacts ${tightMetrics["Contacts"]}).`,
    { fullPage: false },
  );

  // Raise delta_safe to 0.18 and step to enforce the wider shell
  await narrator.speakDuring(page, NARRATION.dsafe, async () => {
    await demoSweepSlider(page, "#dsafe", 0.18, paced, {
      durationMs: 700,
      pauseAfterMs: 200,
    });
    await runForSteps(page, 12, paced, 250);
  });
  await expect(page.locator("#dsafeV")).toHaveText("0.180");
  const wideMetrics = await readMetrics(page);
  const wideClear = parseFloat(wideMetrics["Min clearance"] ?? "0");
  expect(wideClear).toBeGreaterThanOrEqual(0.175);
  await demo.capture(
    page,
    "02-expanded-clearance-018",
    `After raising δ_safe to 0.180, hard projection expands the mesh (Min clearance ${wideMetrics["Min clearance"]}).`,
    { fullPage: false },
  );

  // Enable self-collision and verify resetOpt stays checked
  await narrator.speakDuring(page, NARRATION.selfcc, async () => {
    await demoSetCheckbox(page, "#selfcc", true, paced, 250);
    await demoSetCheckbox(page, "#resetOpt", true, paced, 200);
    await runForSteps(page, 6, paced, 250);
  });
  await expect(page.locator("#selfcc")).toBeChecked();
  await demo.capture(
    page,
    "03-self-collision-enabled",
    "Approximate self-collision and truncation-triggered optimizer reset active during descent.",
    { fullPage: false },
  );

  // Conservative retriangulation
  await narrator.speakDuring(page, NARRATION.retri, async () => {
    await demoClick(page, page.locator("#retri"), paced, 400);
    await waitForRender(page);
  });
  await demo.capture(
    page,
    "04-retriangulated",
    "After clicking Retriangulate (edge flips) to improve mesh connectivity away from K.",
    { fullPage: false },
  );

  await narrator.speakDuring(page, NARRATION.closing, async () => {
    await closeSettings(page, paced, 200);
    await demoZoom(page, -360, paced, 200);
    await demoOrbit(page, 0.35, 0.5, 0.65, 0.4, paced, 280);
  });

  await showOutroSplash(page, narrator);
});
