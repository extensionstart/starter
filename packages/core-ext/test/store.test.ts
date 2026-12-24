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

  it("a get() right after set() sees the patch, so quick uses in a row all count", async () => {
    const key = nextKey();
    const store = defineStore({ key, defaults: { count: 0 } });
    await store.ready;
    const seen: number[] = [];
    store.subscribe(({ count }) => seen.push(count));
    const use = () => store.set({ count: store.get().count + 1 });
    await Promise.all([use(), use(), use()]);
    expect(chromeMock.local.data[key]).toEqual({ count: 3 });
    expect(seen).toEqual([1, 2, 3]); // no older write comes back in between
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

  it("set() rejects when storage refuses the write (quota, lastError)", async () => {
    const key = nextKey();
    const store = defineStore({ key, defaults: { count: 0 } });
    await store.ready;
    chromeMock.local.failNextWith("QUOTA_BYTES quota exceeded");
    await expect(store.set({ count: 1 })).rejects.toThrow(/quota/);
  });
});
