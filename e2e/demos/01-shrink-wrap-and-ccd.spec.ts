import { expect, test } from "@playwright/test";
import {
  closeSettings,
  demoClick,
  demoOrbit,
  demoSetNumber,
  demoZoom,
  installDemoCursor,
  openSettings,
  readMetrics,
  readStepCount,
  runForSteps,
  selectSettingsTab,
  setupEpisode,
  showIntroSplash,
  showOutroSplash,
  waitForAppReady,
  waitForRender,
  type EpisodeContext,
} from "../fixtures/demoHarness";

const NARRATION = {
  intro:
    "Welcome to the Constrained Mesh Enclosure Lab. A cyan deformable mesh wraps around an orange keep-out volume it is never allowed to touch.",
  step:
    "Clicking Step runs a single gradient iteration. Every proposed vertex move is checked by continuous collision detection before committing.",
  run:
    "Press Run to watch the surface shrink-wrap smoothly downhill under area minimization and Laplacian smoothness until it meets the inner barrier.",
  orbit:
    "Drag to orbit and scroll to zoom in. Notice the crisp clearance gap around the orange core—an exact wall, not a soft penalty.",
  metrics:
    "In the live metrics panel, surface area and volume drop while minimum clearance stays safely at or above delta safe.",
} as const;

let ep: EpisodeContext | undefined;
let rawVideoPath: string | undefined;
let passed = false;

test.beforeAll(async () => {
  ep = await setupEpisode({
    slug: "01-shrink-wrap-and-ccd",
    title: "Episode 1 — Shrink-Wrapping & Continuous Collision Detection",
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

test("Episode 1: Shrink-wrapping around the keep-out sphere with exact CCD", async ({
  page,
}) => {
  if (!ep) throw new Error("Episode context not initialized");
  const { demo, narrator, appUrl } = ep;
  const paced = narrator.enabled;

  narrator.start();
  await installDemoCursor(page, paced);

  await showIntroSplash(page, narrator, {
    badge: "Episode 1",
    title: "Shrink-Wrap & Exact CCD",
    subtitle:
      "Watch a deformable mesh flow downhill on surface energy while hard collision walls prevent penetration.",
    commands: ["Step", "Run", "Orbit & Zoom"],
  });

  await page.goto(appUrl);
  await waitForAppReady(page);

  const initialMetrics = await readMetrics(page);
  const initialArea = parseFloat(initialMetrics["Surface area"] ?? "0");
  expect(initialArea).toBeGreaterThan(40);

  await narrator.say(page, NARRATION.intro);
  await demo.capture(
    page,
    "01-initial-enclosure",
    "Initial state: cyan outer icosphere mesh loosely enclosing the orange inner keep-out volume K.",
    { fullPage: false },
  );

  await narrator.speakDuring(page, NARRATION.step, async () => {
    await demoClick(page, page.locator("#stepBtn"), paced, 300);
    await demoClick(page, page.locator("#stepBtn"), paced, 300);
    await demoClick(page, page.locator("#stepBtn"), paced, 300);
    await waitForRender(page);
  });
  expect(await readStepCount(page)).toBeGreaterThanOrEqual(3);
  await demo.capture(
    page,
    "02-single-steps",
    "After three single gradient steps, surface area begins to decrease under exact CCD clamping.",
    { fullPage: false },
  );

  await narrator.speakDuring(page, NARRATION.run, async () => {
    await openSettings(page, paced, { dock: true });
    await demoSetNumber(page, "#spf", 2, paced, 150);
    await closeSettings(page, paced, 150);
    await runForSteps(page, 60, paced, 250);
  });
  await demo.capture(
    page,
    "03-shrink-wrapped",
    "After 60+ iterations, the cyan surface contracts tightly onto the clearance shell around K.",
    { fullPage: false },
  );

  await narrator.speakDuring(page, NARRATION.orbit, async () => {
    await demoOrbit(page, 0.35, 0.5, 0.65, 0.38, paced, 250);
    await demoZoom(page, -420, paced, 250);
    await demoOrbit(page, 0.6, 0.42, 0.38, 0.58, paced, 250);
  });
  await demo.capture(
    page,
    "04-close-up-clearance",
    "Zoomed and orbited view showing the hard clearance gap between the wrapped mesh and the orange keep-out core.",
    { fullPage: false },
  );

  const finalMetrics = await readMetrics(page);
  const finalArea = parseFloat(finalMetrics["Surface area"] ?? "999");
  const minClear = parseFloat(finalMetrics["Min clearance"] ?? "0");
  expect(finalArea).toBeLessThan(initialArea);
  expect(minClear).toBeGreaterThanOrEqual(0.045);

  await narrator.speakDuring(page, NARRATION.metrics, async () => {
    await openSettings(page, paced, { dock: true });
    await selectSettingsTab(page, "tab-analysis", paced, 300);
    await expect(page.locator("#metrics")).toBeVisible();
  });
  await showOutroSplash(page, narrator);
});
