import { expect, test } from "@playwright/test";
import { statSync } from "node:fs";
import {
  closeSettings,
  createSampleBoxSTL,
  demoClick,
  demoOrbit,
  demoSelect,
  demoSetCheckbox,
  demoSetNumber,
  demoZoom,
  ensureControlVisible,
  installDemoCursor,
  openSettings,
  readMetrics,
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
    "You are not limited to the built-in sphere. The Geometry I/O section lets you import any closed STL mesh as the keep-out core and export the wrapped enclosure.",
  importStl:
    "Click Import inner STL to load an elongated rectangular beam. The lab automatically welds vertices, orients normals outward, centers the mesh, and scales it to the fit radius.",
  wrap:
    "Now switch to QQN and press Run. Watch the spherical outer mesh deform asymmetrically, hugging the flat faces and sharp edges of the imported bar.",
  orbit:
    "Orbiting around the scene shows how the cyan triangulated skin conforms cleanly around the rectangular obstacle without ever crossing its boundary.",
  exportStl:
    "Enable Export in source units and click Export outer STL to download a ready-to-use binary STL of the finished enclosure.",
  resetDefault:
    "Finally, click Use default sphere anytime to restore the built-in icosphere keep-out shape.",
} as const;

let ep: EpisodeContext | undefined;
let rawVideoPath: string | undefined;
let passed = false;

test.beforeAll(async () => {
  ep = await setupEpisode({
    slug: "05-custom-stl-import-and-export",
    title: "Episode 5 — Custom STL Import & Enclosure Export",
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

test("Episode 5: Import a custom STL keep-out volume, shrink-wrap it, and export binary STL", async ({
  page,
}) => {
  if (!ep) throw new Error("Episode context not initialized");
  const { demo, narrator, appUrl } = ep;
  const paced = narrator.enabled;

  narrator.start();
  await installDemoCursor(page, paced);

  await showIntroSplash(page, narrator, {
    badge: "Episode 5",
    title: "Custom STL Import & Export",
    subtitle:
      "Wrap any closed STL obstacle with auto-centering and export the resulting enclosure as binary STL.",
    commands: ["Import STL", "Shrink-Wrap", "Export STL"],
  });

  await page.goto(appUrl);
  await waitForAppReady(page);
  await openSettings(page, paced, { dock: true });
  await selectSettingsTab(page, "tab-geo", paced);
  await expect(page.locator("#importK")).toBeVisible();

  await narrator.say(page, NARRATION.intro);

  // Import custom ASCII STL via file chooser triggered by #importK
  await narrator.speakDuring(page, NARRATION.importStl, async () => {
    const chooserPromise = page.waitForEvent("filechooser");
    await demoClick(page, page.locator("#importK"), paced, 200);
    const chooser = await chooserPromise;
    await chooser.setFiles({
      name: "beam-bar.stl",
      mimeType: "model/stl",
      buffer: createSampleBoxSTL(),
    });
    await expect(page.locator("#kinfo")).toContainText("beam-bar.stl");
    await waitForRender(page);
  });
  await demo.capture(
    page,
    "01-stl-imported",
    "Imported beam-bar.stl (12 tris / 8 verts) auto-centered and scaled to fit radius 0.95.",
    { fullPage: false },
  );

  // Shrink-wrap around the imported rectangular bar using QQN
  await narrator.speakDuring(page, NARRATION.wrap, async () => {
    await selectSettingsTab(page, "tab-sim", paced, 200);
    await ensureControlVisible(page, "#opt", paced);
    await demoSelect(page, page.locator("#opt"), "qqn", paced, 200);
    await demoSetNumber(page, "#spf", 2, paced, 150);
    await runForSteps(page, 55, paced, 250);
  });
  const wrappedMetrics = await readMetrics(page);
  expect(parseFloat(wrappedMetrics["Min clearance"] ?? "0")).toBeGreaterThanOrEqual(0.045);
  await demo.capture(
    page,
    "02-wrapped-custom-stl",
    `QQN shrink-wrap around beam-bar.stl (Area ${wrappedMetrics["Surface area"]}, Min clearance ${wrappedMetrics["Min clearance"]}).`,
    { fullPage: false },
  );

  // Orbit and zoom to inspect the asymmetric enclosure
  await narrator.speakDuring(page, NARRATION.orbit, async () => {
    await closeSettings(page, paced, 200);
    await demoZoom(page, -350, paced, 200);
    await demoOrbit(page, 0.35, 0.5, 0.7, 0.36, paced, 280);
    await demoOrbit(page, 0.65, 0.4, 0.32, 0.62, paced, 280);
  });
  await demo.capture(
    page,
    "03-orbited-custom-enclosure",
    "Close-up orbited view of the outer mesh hugging the rectangular keep-out bar.",
    { fullPage: false },
  );

  // Export binary STL in source units
  await narrator.speakDuring(page, NARRATION.exportStl, async () => {
    await openSettings(page, paced, { dock: true });
    await selectSettingsTab(page, "tab-geo", paced, 200);
    await demoSetCheckbox(page, "#srcUnits", true, paced, 200);
    const downloadPromise = page.waitForEvent("download");
    await demoClick(page, page.locator("#exportM"), paced, 300);
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toBe("beam-bar-enclosure.stl");
    const dlPath = await download.path();
    expect(dlPath).toBeTruthy();
    if (dlPath) {
      // Binary STL for 320-triangle icosphere(2) = 84 + 50 * 320 = 16084 bytes
      expect(statSync(dlPath).size).toBe(16084);
    }
  });
  await demo.capture(
    page,
    "04-exported-binary-stl",
    "Exported beam-bar-enclosure.stl (16,084 bytes binary STL) in source coordinates.",
    { fullPage: false },
  );

  // Restore default sphere
  await narrator.speakDuring(page, NARRATION.resetDefault, async () => {
    await demoClick(page, page.locator("#useDefaultK"), paced, 300);
    await expect(page.locator("#kinfo")).toContainText("icosphere (built-in)");
    await waitForRender(page);
  });
  await demo.capture(
    page,
    "05-restored-default-sphere",
    "Restored the built-in icosphere keep-out volume.",
    { fullPage: false },
  );

  await showOutroSplash(page, narrator);
});
