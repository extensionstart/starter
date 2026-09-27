/**
 * Vitest setup for code built on core-ext: installs the chrome mock and
 * clears its data before every test. List it in `setupFiles` and read the
 * mock from here:
 *
 *   setupFiles: ["@extensionstart/core-ext/testing/setup"]
 *   import { chromeMock } from "@extensionstart/core-ext/testing/setup";
 */
import { beforeEach, vi } from "vitest";
import { installChromeMock, type ChromeMock } from "./chrome-mock";

// Tests register handlers after module evaluation, which trips the
// late-registration warning (registration.ts). It is noise in unit runs.
vi.spyOn(console, "warn").mockImplementation(() => {});

export const chromeMock: ChromeMock = installChromeMock();

beforeEach(() => {
  chromeMock.reset();
});
