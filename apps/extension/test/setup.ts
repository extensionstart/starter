import { beforeEach, vi } from "vitest";
import { installChromeMock } from "@extensionstart/core-ext/testing";

// core-ext's primitives (stores, migrations, messaging) use the callback
// `chrome` API. WXT's test setup stubs `chrome` and `browser` with its
// promise-based fake browser; `browser` keeps it, `chrome` gets core-ext's
// mock back before every test.
export const chromeMock = installChromeMock();
const chromeApi = (globalThis as unknown as { chrome: unknown }).chrome;

beforeEach(() => {
  vi.stubGlobal("chrome", chromeApi);
});
