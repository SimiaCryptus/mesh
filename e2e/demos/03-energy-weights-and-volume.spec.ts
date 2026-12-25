import { expect, test } from "@playwright/test";
import {
  closeSettings,
  demoOrbit,
  demoSetNumber,
  demoSetWeight,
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
    "Six differentiable energy sliders shape how the enclosure behaves—while the hard collision wall stays completely independent of your weights.",
  volume:
    "Let's set Target Volume to twelve and dial up lambda vol while reducing lambda area. The surface contracts to match the exact volume budget.",
  regularity:
    "Next, turn up angular regularity and Laplacian smoothness. Triangles pull toward sixty-degree equilateral shapes and sharp creases relax.",
  fidelity:
    "Finally, raising lambda fit pulls vertices back toward their initial landmark coordinates, creating a spring-like tug-of-war against volume pressure.",
  closing:
    "Because constraints are enforced geometrically rather than as stiff penalties, you can blend any combination of energy terms freely.",
} as const;

let ep: EpisodeContext | undefined;
let rawVideoPath: string | undefined;
let passed = false;

test.beforeAll(async () => {
  ep = await setupEpisode({
    slug: "03-energy-weights-and-volume",
    title: "Episode 3 — Shaping Surfaces with Energy Functionals",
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

test("Episode 3: Explore volume matching, angular regularity, smoothness, and fidelity weights", async ({
  page,
}) => {
  if (!ep) throw new Error("Episode context not initialized");
  const { demo, narrator, appUrl } = ep;
  const paced = narrator.enabled;

  narrator.start();
  await installDemoCursor(page, paced);

  await showIntroSplash(page, narrator, {
    badge: "Episode 3",
    title: "Energy Functionals & Volume",
    subtitle:
      "Tune area, target volume, angular regularity, Laplacian smoothness, and landmark fidelity in real time.",
    commands: ["λ vol", "λ ang & smooth", "λ fit"],
  });

  await page.goto(appUrl);
  await waitForAppReady(page);
  await openSettings(page, paced, { dock: true });
  await expect(page.locator("#weights")).toBeVisible();

  const initMetrics = await readMetrics(page);
  const initVol = parseFloat(initMetrics["Volume"] ?? "0");
  expect(initVol).toBeGreaterThan(30);

  await narrator.say(page, NARRATION.intro);
  await demo.capture(
    page,
    "01-default-weights",
    `Starting configuration with initial volume ${initMetrics["Volume"]} and default energy weights.`,
    { fullPage: false },
  );

  // Target volume matching
  await narrator.speakDuring(page, NARRATION.volume, async () => {
    await demoSetNumber(page, "#spf", 2, paced, 150);
    await demoSetNumber(page, "#vstar", 12, paced, 200);
    await demoSetWeight(page, "area", 0.1, paced, { durationMs: 450, pauseAfterMs: 150 });
    await demoSetWeight(page, "vol", 1.4, paced, { durationMs: 550, pauseAfterMs: 150 });
    await runForSteps(page, 40, paced, 250);
  });
  const volMetrics = await readMetrics(page);
  const afterVol = parseFloat(volMetrics["Volume"] ?? "999");
  expect(afterVol).toBeLessThan(initVol);
  await demo.capture(
    page,
    "02-volume-matched",
    `Volume matching active (Target Vol = 12): enclosed volume dropped to ${volMetrics["Volume"]}.`,
    { fullPage: false },
  );

  // Angular regularity & Laplacian smoothness
  await narrator.speakDuring(page, NARRATION.regularity, async () => {
    await demoSetWeight(page, "ang", 0.65, paced, { durationMs: 500, pauseAfterMs: 150 });
    await demoSetWeight(page, "smooth", 1.1, paced, { durationMs: 500, pauseAfterMs: 150 });
    await runForSteps(page, 25, paced, 250);
  });
  const regMetrics = await readMetrics(page);
  await demo.capture(
    page,
    "03-regularized-smooth",
    `High λ ang and λ smooth regularize triangle angles (${regMetrics["Angular"]}) and Laplacian energy (${regMetrics["Laplacian"]}).`,
    { fullPage: false },
  );

  // Landmark fidelity pulls back outward
  await narrator.speakDuring(page, NARRATION.fidelity, async () => {
    await demoSetWeight(page, "vol", 0.2, paced, { durationMs: 450, pauseAfterMs: 150 });
    await demoSetWeight(page, "fit", 1.5, paced, { durationMs: 550, pauseAfterMs: 150 });
    await runForSteps(page, 30, paced, 250);
  });
  const fitMetrics = await readMetrics(page);
  const afterFitVol = parseFloat(fitMetrics["Volume"] ?? "0");
  expect(afterFitVol).toBeGreaterThan(afterVol);
  await demo.capture(
    page,
    "04-fidelity-pullback",
    `Enabling λ fit pulls the mesh back toward its initial landmarks (Volume rose to ${fitMetrics["Volume"]}).`,
    { fullPage: false },
  );

  await narrator.speakDuring(page, NARRATION.closing, async () => {
    await closeSettings(page, paced, 200);
    await demoOrbit(page, 0.35, 0.5, 0.62, 0.42, paced, 250);
  });

  await showOutroSplash(page, narrator);
});
