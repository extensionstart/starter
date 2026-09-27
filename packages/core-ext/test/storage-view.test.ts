import { describe, expect, it } from "vitest";
import { defineStorageView } from "../src/storage-view";
import { chromeMock } from "../src/testing/setup";

const tick = () => new Promise((r) => setTimeout(r, 0));

/** Mirrors the shape the app's views build: loading flag + normalized value. */
const loadingView = (key: string) =>
  defineStorageView<{ loading: boolean; value: string }>(
    key,
    (raw) => ({ loading: false, value: typeof raw === "string" ? raw : "default" }),
    { initial: { loading: true, value: "default" } },
  );

describe("defineStorageView", () => {
  it("hydrates the stored value through normalize, junk included", async () => {
    chromeMock.local.data["k"] = "stored";
    const view = loadingView("k");
    view.subscribe(() => {});
    await tick();
    expect(view.getSnapshot()).toEqual({ loading: false, value: "stored" });

    chromeMock.local.data["j"] = { nope: true };
    const junk = loadingView("j");
    junk.subscribe(() => {});
    await tick();
    expect(junk.getSnapshot()).toEqual({ loading: false, value: "default" });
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
});
