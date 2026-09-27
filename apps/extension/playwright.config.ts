import { defineConfig } from "@playwright/test";

// Run `pnpm e2e` (it builds first). An extension needs a persistent context
// per test, so one worker keeps the profiles deterministic.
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
