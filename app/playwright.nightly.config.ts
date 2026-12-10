import { defineConfig } from "@playwright/test";

// Tier 2 (nightly): drives the PACKAGED app. Kept apart from playwright.config.ts so tier 1 never runs it.
export default defineConfig({
  testDir: "tests/nightly",
  timeout: 25 * 60_000,
  workers: 1,
  reporter: "list",
});
