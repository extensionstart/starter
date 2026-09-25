import { defineConfig } from "@playwright/test";

// Run `pnpm e2e` (builds first). Extensions need a persistent
// context per test — keep a single worker for deterministic profiles.
export default defineConfig({
  testDir: "./e2e",
  timeout: 30_000,
  workers: 1,
  retries: process.env.CI ? 2 : 0,
  reporter: process.env.CI ? [["list"], ["github"]] : [["list"]],
  use: {
    trace: "retain-on-failure",
  },
});
