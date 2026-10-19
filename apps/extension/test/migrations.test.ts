/**
 * The real migration chain on a worker start: a fresh install is stamped
 * with the current schema version and keeps what it stored.
 */
import { describe, expect, it, vi } from "vitest";
import { chromeMock } from "./setup";

/**
 * Runs the chain over `stored` the way a worker start does: at import, so
 * each call imports afresh. Returns storage after it and the version the
 * chain stamps.
 */
async function migrate(stored: Record<string, unknown>) {
  chromeMock.local.data = { ...stored };
  vi.resetModules();
  const { migrations } = await import("@/entrypoints/background/migrations");
  await migrations.ready;
  return { data: chromeMock.local.data, version: migrations.version };
}

describe("storage migrations", () => {
  it("stamps an unversioned install with the current version and keeps keys no migration changes", async () => {
    const { data, version } = await migrate({ settings: { theme: "dark" }, user: { uid: "u" } });
    expect(data).toMatchObject({ schemaVersion: version, settings: { theme: "dark" }, user: { uid: "u" } });
  });

  // Each migration gets its own test here (/add-migration): the snapshot
  // stamped with the version before it in, the new shape out.
});
