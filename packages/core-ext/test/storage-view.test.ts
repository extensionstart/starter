import { describe, expect, it } from "vitest";
import { defineStorageView } from "../src/storage-view";
import { chromeMock } from "../src/testing/setup";

const tick = () => new Promise((r) => setTimeout(r, 0));

/** Mirrors the shape core-billing builds: loading flag + normalized value. */
const loadingView = (key: string) =>
  defineStorageView<{ loading: boolean; value: string }>(
    key,
    (raw) => ({ loading: false, value: typeof raw === "string" ? raw : "default" }),
    { initial: { loading: true, value: "default" } },
  );

describe("defineStorageView", () => {
  it("serves the initial value, then normalize(undefined) when storage is empty", async () => {
    const view = loadingView("k");
    expect(view.getSnapshot()).toEqual({ loading: true, value: "default" });
    view.subscribe(() => {});
    await tick();
    expect(view.getSnapshot()).toEqual({ loading: false, value: "default" });
  });

  it("defaults the initial value to normalize(undefined) when none is given", () => {
    const view = defineStorageView("k", (raw) => raw ?? null);
    expect(view.getSnapshot()).toBeNull();
  });

  it("does not touch storage until the first subscribe", async () => {
    let reads = 0;
    const originalGet = chromeMock.local.get;
    chromeMock.local.get = ((key, callback) => {
      reads++;
      originalGet(key, callback);
    }) as typeof chromeMock.local.get;
    const view = loadingView("k");
    await tick();
    expect(reads).toBe(0);
    view.subscribe(() => {});
    expect(reads).toBe(1);
    chromeMock.local.get = originalGet;
  });

  it("hydrates the stored value through normalize", async () => {
    chromeMock.local.data["k"] = "stored";
    const view = loadingView("k");
    view.subscribe(() => {});
    await tick();
    expect(view.getSnapshot()).toEqual({ loading: false, value: "stored" });
  });

  it("notifies subscribers on background writes and normalizes removals", async () => {
    const view = loadingView("k");
    let notified = 0;
    view.subscribe(() => notified++);
    await tick();

    await new Promise<void>((resolve) => chromeMock.local.set({ k: "written" }, resolve));
    await tick();
    expect(view.getSnapshot()).toEqual({ loading: false, value: "written" });

    await new Promise<void>((resolve) => chromeMock.local.remove("k", resolve));
    await tick();
    expect(view.getSnapshot()).toEqual({ loading: false, value: "default" });
    expect(notified).toBeGreaterThanOrEqual(3);
  });

  it("never lets the initial read clobber an onChanged event that landed first", async () => {
    chromeMock.local.data["k"] = "stale";
    const view = loadingView("k");
    view.subscribe(() => {});
    // Emit a change synchronously, before the async get callback resolves.
    chromeMock.storageChanged.emit({ k: { newValue: "fresh" } }, "local");
    expect(view.getSnapshot()).toEqual({ loading: false, value: "fresh" });
    await tick();
    expect(view.getSnapshot()).toEqual({ loading: false, value: "fresh" });
  });

  it("ignores changes to other keys and other areas", async () => {
    const view = loadingView("k");
    view.subscribe(() => {});
    await tick();

    await new Promise<void>((resolve) => chromeMock.local.set({ other: "x" }, resolve));
    await new Promise<void>((resolve) => chromeMock.session.set({ k: "session-x" }, resolve));
    await tick();
    expect(view.getSnapshot()).toEqual({ loading: false, value: "default" });
  });

  it("normalizes junk stored values instead of crashing", async () => {
    chromeMock.local.data["k"] = { nope: true };
    const view = loadingView("k");
    view.subscribe(() => {});
    await tick();
    expect(view.getSnapshot()).toEqual({ loading: false, value: "default" });
  });

  it("watches non-local areas when configured", async () => {
    const view = defineStorageView("k", (raw) => (typeof raw === "string" ? raw : null), {
      area: "session",
    });
    view.subscribe(() => {});
    await tick();

    await new Promise<void>((resolve) => chromeMock.session.set({ k: "session-value" }, resolve));
    await tick();
    expect(view.getSnapshot()).toBe("session-value");
  });

  it("unsubscribe stops notifications for that listener only", async () => {
    const view = loadingView("k");
    let first = 0;
    let second = 0;
    const unsubscribe = view.subscribe(() => first++);
    view.subscribe(() => second++);
    await tick();
    unsubscribe();

    await new Promise<void>((resolve) => chromeMock.local.set({ k: "x" }, resolve));
    await tick();
    expect(first).toBe(1); // initial read only
    expect(second).toBeGreaterThanOrEqual(2);
  });
});
