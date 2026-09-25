import { defineConfig } from "vitest/config";

// Three suites, one per `pnpm` script:
//   unit       `test`            no network, no emulator
//   rules      `test:rules`      the Firestore emulator (firebase emulators:exec sets FIRESTORE_EMULATOR_HOST)
//   lifecycle  `test:lifecycle`  live Stripe test mode, STRIPE_SECRET_KEY set (skipped without it)
export default defineConfig({
  test: {
    projects: [
      { test: { name: "unit", environment: "node", include: ["test/**/*.test.ts"] } },
      {
        test: {
          name: "rules",
          environment: "node",
          include: ["test-rules/**/*.test.ts"],
          testTimeout: 15_000,
          hookTimeout: 30_000,
        },
      },
      {
        test: {
          name: "lifecycle",
          environment: "node",
          include: ["test-integration/**/*.test.ts"],
          testTimeout: 180_000,
          hookTimeout: 120_000,
        },
      },
    ],
  },
});
