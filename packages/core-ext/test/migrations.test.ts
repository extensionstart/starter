import { describe, expect, it } from "vitest";
import { defineMigrations, type MigrationsOptions } from "../src/migrations";
import { chromeMock } from "../src/testing/setup";

// The canonical v1→v2 fixture: settings reshaped, a legacy key retired.
const V1_TO_V2: MigrationsOptions = {
  version: 2,
  migrations: {
    1: (data) => ({ ...data, settings: { theme: "auto" } }),
    2: (data) => {
      const { legacyCounter, ...rest } = data;
      const count = typeof legacyCounter === "number" ? legacyCounter : 0;
      return { ...rest, usage: { count } };
    },
  },
};

describe("defineMigrations (storage shell)", () => {
  it("migrates persisted data, stamps the version, removes retired keys", async () => {
    chromeMock.local.data = { schemaVersion: 1, settings: { theme: "dark" }, legacyCounter: 3 };
    const handle = defineMigrations(V1_TO_V2);
    await expect(handle.ready).resolves.toEqual([2]);
    expect(chromeMock.local.data).toEqual({
      schemaVersion: 2,
      settings: { theme: "dark" },
      usage: { count: 3 },
    });
  });

  it("treats missing version as 0 (pre-versioning installs)", async () => {
    chromeMock.local.data = { legacyCounter: 1 };
    await defineMigrations(V1_TO_V2).ready;
    expect(chromeMock.local.data["schemaVersion"]).toBe(2);
    expect(chromeMock.local.data["usage"]).toEqual({ count: 1 });
  });

  it("is idempotent: a second worker start does nothing", async () => {
    chromeMock.local.data = { legacyCounter: 1 };
    await defineMigrations(V1_TO_V2).ready;
    const after = { ...chromeMock.local.data };
    await expect(defineMigrations(V1_TO_V2).ready).resolves.toEqual([]);
    expect(chromeMock.local.data).toEqual(after);
  });

  it("writes only the keys a migration changed: a concurrent write to another key survives", async () => {
    chromeMock.local.data = { schemaVersion: 1, settings: { theme: "dark" }, legacyCounter: 3, user: "old" };
    const handle = defineMigrations(V1_TO_V2);
    // Another module writes while the migration runs (after its snapshot read).
    await Promise.resolve();
    chromeMock.local.data["user"] = "new";
    await handle.ready;
    expect(chromeMock.local.data).toEqual({
      schemaVersion: 2,
      settings: { theme: "dark" },
      usage: { count: 3 },
      user: "new",
    });
  });

  it("leaves a downgrade (stored > target) untouched", async () => {
    chromeMock.local.data = { schemaVersion: 9, future: true };
    await expect(defineMigrations(V1_TO_V2).ready).resolves.toEqual([]);
    expect(chromeMock.local.data).toEqual({ schemaVersion: 9, future: true });
  });
});
