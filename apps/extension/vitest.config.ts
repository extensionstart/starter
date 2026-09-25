import { defineConfig } from "vitest/config";
import { WxtVitest } from "wxt/testing/vitest-plugin";

// Unit tests for the app's own logic (the packages test theirs). WxtVitest
// brings the `@/` aliases, the auto-imports and a fake `browser`; the setup
// file adds core-ext's `chrome` mock. Playwright e2e lives in e2e/.
export default defineConfig({
  plugins: [WxtVitest()],
  test: {
    include: ["test/**/*.test.ts"],
    setupFiles: ["./test/setup.ts"],
  },
});
