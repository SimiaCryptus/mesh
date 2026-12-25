import { expect, test } from "@playwright/test";
import {
  closeSettings,
  demoClick,
  demoOrbit,
  demoSelect,
  demoSetNumber,
  demoSetWeight,
  ensureControlVisible,
  installDemoCursor,
  openSettings,
  readMetrics,
  runForSteps,
  setupEpisode,
  showIntroSplash,
  showOutroSplash,
  waitForAppReady,
  type EpisodeContext,
} from "../fixtures/demoHarness";

const NARRATION = {
  intro:
    "When edge-length entropy is active, many different tessellations tie for optimal energy. Which one wins depends on the optimizer itself.",
  setup:
    "Let's raise the edge-length entropy weight lambda len and keep area minimization active so the surface wraps tightly while equalizing edge lengths.",
  adam:
    "First, we run Adam. Adaptive per-coordinate momentum contracts the mesh steadily, settling into Adam's characteristic facet pattern.",
  lbfgs:
    "Now reset and switch to L-BFGS. Its quasi-Newton curvature memory takes bolder, coordinated steps until collision resets redirect the trajectory.",
  qqn:
    "Finally, reset and select QQN, the Quadratic-Quasi-Newton method. Its curved search path bends from gradient descent into quasi-Newton strides.",
  compare:
    "Same starting mesh, same energy, same hard wall—yet each optimizer writes its own geometric fingerprint onto the converged surface.",
} as const;

let ep: EpisodeContext | undefined;
let rawVideoPath: string | undefined;
let passed = false;

test.beforeAll(async () => {
  ep = await setupEpisode({
    slug: "02-optimizer-fingerprinting",
    title: "Episode 2 — Optimizer Fingerprinting: Adam vs L-BFGS vs QQN",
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

test("Episode 2: Compare Adam, L-BFGS, and QQN on the same constrained energy", async ({
  page,
}) => {
  if (!ep) throw new Error("Episode context not initialized");
  const { demo, narrator, appUrl } = ep;
  const paced = narrator.enabled;

  narrator.start();
  await installDemoCursor(page, paced);

  await showIntroSplash(page, narrator, {
    badge: "Episode 2",
    title: "Optimizer Fingerprinting",
    subtitle:
      "Compare how Adam, L-BFGS, and QQN break ties among degenerate edge-length entropy optima.",
    commands: ["Adam", "L-BFGS", "QQN"],
  });

  await page.goto(appUrl);
  await waitForAppReady(page);

  await narrator.say(page, NARRATION.intro);

  await narrator.speakDuring(page, NARRATION.setup, async () => {
    await openSettings(page, paced, { dock: true });
    await expect(page.locator("#opt")).toBeVisible();
    await demoSetNumber(page, "#spf", 2, paced, 150);
    await demoSetWeight(page, "len", 1.2, paced, { durationMs: 600, pauseAfterMs: 200 });
    await demoSetWeight(page, "area", 0.5, paced, { durationMs: 450, pauseAfterMs: 200 });
  });

  // 1. Adam
  await narrator.speakDuring(page, NARRATION.adam, async () => {
    await ensureControlVisible(page, "#opt", paced);
    await demoSelect(page, page.locator("#opt"), "adam", paced, 200);
    await runForSteps(page, 45, paced, 250);
  });
  const adamMetrics = await readMetrics(page);
  expect(parseFloat(adamMetrics["Min clearance"] ?? "0")).toBeGreaterThanOrEqual(0.045);
  await demo.capture(
    page,
    "01-adam-fingerprint",
    `Adam after 45+ steps (Area ${adamMetrics["Surface area"]}, Entropy H ${adamMetrics["Entropy H"]}).`,
    { fullPage: false },
  );

  // 2. L-BFGS
  await narrator.speakDuring(page, NARRATION.lbfgs, async () => {
    await demoClick(page, page.locator("#reset"), paced, 250);
    await ensureControlVisible(page, "#opt", paced);
    await demoSelect(page, page.locator("#opt"), "lbfgs", paced, 250);
    await runForSteps(page, 45, paced, 250);
  });
  const lbfgsMetrics = await readMetrics(page);
  expect(parseFloat(lbfgsMetrics["Min clearance"] ?? "0")).toBeGreaterThanOrEqual(0.045);
  await demo.capture(
    page,
    "02-lbfgs-fingerprint",
    `L-BFGS after 45+ steps (Area ${lbfgsMetrics["Surface area"]}, Entropy H ${lbfgsMetrics["Entropy H"]}).`,
    { fullPage: false },
  );

  // 3. QQN
  await narrator.speakDuring(page, NARRATION.qqn, async () => {
    await demoClick(page, page.locator("#reset"), paced, 250);
    await ensureControlVisible(page, "#opt", paced);
    await demoSelect(page, page.locator("#opt"), "qqn", paced, 250);
    await runForSteps(page, 45, paced, 250);
  });
  const qqnMetrics = await readMetrics(page);
  expect(parseFloat(qqnMetrics["Min clearance"] ?? "0")).toBeGreaterThanOrEqual(0.045);
  await demo.capture(
    page,
    "03-qqn-fingerprint",
    `QQN after 45+ steps (Area ${qqnMetrics["Surface area"]}, Entropy H ${qqnMetrics["Entropy H"]}).`,
    { fullPage: false },
  );

  await narrator.speakDuring(page, NARRATION.compare, async () => {
    await closeSettings(page, paced, 200);
    await demoOrbit(page, 0.35, 0.48, 0.68, 0.4, paced, 300);
  });
  await demo.capture(
    page,
    "04-qqn-orbited",
    "Orbited QQN surface illustrating how the optimizer's trajectory shapes the final geometry.",
    { fullPage: false },
  );

  await showOutroSplash(page, narrator);
});
