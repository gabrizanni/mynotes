import { defineConfig } from "@playwright/test";

/** The app installed on Windows (`.github/workflows/installed-app-windows.yml`). There is one app and one screen: one walk at a time. */
export default defineConfig({
  testDir: ".",
  outputDir: "../../test-results/installed",
  reporter: [["list"]],
  workers: 1,
  timeout: 20 * 60_000,
  expect: { timeout: 20_000 },
});
