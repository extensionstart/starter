import { describe, expect, it } from "vitest";
import { defineStore } from "../src/store";
import { chromeMock } from "../src/testing/setup";

let storeId = 0;
const nextKey = () => `store-${++storeId}`;

describe("defineStore", () => {
  it("throws when read before hydration (ready-gate)", () => {
    const store = defineStore({ key: nextKey(), defaults: { a: 1 } });
    expect(() => store.get()).toThrow(/before hydration/);
  });

  it("hydrates defaults when storage is empty", async () => {
    const store = defineStore({ key: nextKey(), defaults: { theme: "auto" } });
    await store.ready;
    expect(store.get()).toEqual({ theme: "auto" });
  });

  it("merges persisted state over defaults on hydration", async () => {
    const key = nextKey();
    chromeMock.local.data[key] = { theme: "dark" };
    const store = defineStore({ key, defaults: { theme: "auto", locale: "en" } });
    await store.ready;
    expect(store.get()).toEqual({ theme: "dark", locale: "en" });
  });

  it("set() persists to the storage area and notifies subscribers", async () => {
    const key = nextKey();
    const store = defineStore({ key, defaults: { count: 0 } });
    await store.ready;

    const seen: number[] = [];
    store.subscribe((v) => seen.push(v.count));

    await store.set({ count: 5 });
    expect(store.get().count).toBe(5);
    expect(chromeMock.local.data[key]).toEqual({ count: 5 });
    expect(seen).toContain(5);
  });

  it("picks up external changes via storage.onChanged (cross-context sync)", async () => {
    const key = nextKey();
    const store = defineStore({ key, defaults: { count: 0 } });
    await store.ready;

    // Simulate another context writing the same key.
    await new Promise<void>((resolve) => chromeMock.local.set({ [key]: { count: 99 } }, resolve));
    await new Promise((r) => setTimeout(r, 0));

    expect(store.get().count).toBe(99);
  });

  it("supports the session and sync areas", async () => {
    const key = nextKey();
    const store = defineStore({ key, area: "session", defaults: { token: null as string | null } });
    await store.ready;
    await store.set({ token: "abc" });
    expect(chromeMock.session.data[key]).toEqual({ token: "abc" });
    expect(chromeMock.local.data[key]).toBeUndefined();
  });

  it("set() rejects when storage refuses the write (quota, lastError)", async () => {
    const key = nextKey();
    const store = defineStore({ key, defaults: { count: 0 } });
    await store.ready;
    chromeMock.local.failNextWith("QUOTA_BYTES quota exceeded");
    await expect(store.set({ count: 1 })).rejects.toThrow(/quota/);
  });

  it("a typo in set() is a compile error, not a junk key", () => {
    const store = defineStore({ key: nextKey(), defaults: { theme: "auto" } });
    // @ts-expect-error `them` is not a setting
    void store.set({ them: "dark" });
  });
});
