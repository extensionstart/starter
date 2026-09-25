import { defineConfig } from "vitest/config";

export default defineConfig({ test: { setupFiles: ["@extensionstart/core-ext/testing/setup"] } });
