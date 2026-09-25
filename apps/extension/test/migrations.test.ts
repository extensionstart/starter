/**
 * The real migration chain on a worker start: a fresh install is stamped
 * with the current schema version and keeps what it stored.
 */
import { describe, expect, it, vi } from "vitest";
import { chromeMock } from "./setup";

/** Runs the chain over `stored` the way a worker start does: at import, so each call imports afresh. */
async function migrate(stored: Record<string, unknown>) {
  chromeMock.local.data = { ...stored };
  vi.resetModules();
  const { migrations } = await import("@/entrypoints/background/migrations");
  await migrations.ready;
  return chromeMock.local.data;
}

describe("storage migrations", () => {
  it("stamps an unversioned install and keeps its keys", async () => {
    const data = await migrate({ settings: { theme: "dark" }, user: { uid: "u" } });
    expect(data).toEqual({ schemaVersion: 1, settings: { theme: "dark" }, user: { uid: "u" } });
  });
});
