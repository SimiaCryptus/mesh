import { existsSync } from "node:fs";
import { defineConfig } from "@playwright/test";

const hasSystemChrome = existsSync("/opt/google/chrome/chrome");
const recordVideo = process.env.DEMO_VIDEO !== "0";

export default defineConfig({
  testDir: ".",
  testMatch: /.*\.spec\.ts$/,
  timeout: 300000,
  expect: {
    timeout: 30000,
  },
  use: {
    channel: !process.env.CI && hasSystemChrome ? "chrome" : undefined,
    viewport: { width: 1440, height: 1000 },
    video: recordVideo
      ? { mode: "on", size: { width: 1440, height: 1000 } }
      : "off",
    trace: "retain-on-failure",
  },
  workers: 1,
});
