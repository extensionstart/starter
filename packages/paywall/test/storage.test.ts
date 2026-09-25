import { describe, expect, it } from "vitest";
import { accessSource, paywallSource, ACCESS_STORAGE_KEY, PAYWALL_STORAGE_KEY } from "../src/storage";
import { chromeMock } from "@extensionstart/core-ext/testing/setup";

const tick = () => new Promise((r) => setTimeout(r, 0));

function setLocal(key: string, value: unknown): Promise<void> {
  return new Promise((resolve) => chromeMock.local.set({ [key]: value }, resolve));
}

describe("storage sources", () => {
  it("paywallSource streams the active wall and clears on removal", async () => {
    let notified = 0;
    const unsubscribe = paywallSource.subscribe(() => notified++);
    await tick();

    await setLocal(PAYWALL_STORAGE_KEY, { reason: "pro", feature: "export" });
    await tick();
    expect(paywallSource.getSnapshot()?.reason).toBe("pro");

    await new Promise<void>((resolve) => chromeMock.local.remove(PAYWALL_STORAGE_KEY, resolve));
    await tick();
    expect(paywallSource.getSnapshot()).toBeNull();
    expect(notified).toBeGreaterThanOrEqual(2);
    unsubscribe();
  });

  it("drops malformed stored values and reasons it does not know", async () => {
    const unsubscribe = paywallSource.subscribe(() => {});
    await setLocal(PAYWALL_STORAGE_KEY, { nope: true });
    await tick();
    expect(paywallSource.getSnapshot()).toBeNull();
    await setLocal(PAYWALL_STORAGE_KEY, { reason: "from-a-newer-build" });
    await tick();
    expect(paywallSource.getSnapshot()).toBeNull();
    unsubscribe();
  });

  it("accessSource requires a plan and a features map", async () => {
    const unsubscribe = accessSource.subscribe(() => {});
    await setLocal(ACCESS_STORAGE_KEY, { plan: "pro" });
    await tick();
    expect(accessSource.getSnapshot()).toBeNull();
    await setLocal(ACCESS_STORAGE_KEY, { plan: "pro", source: "paid", features: {} });
    await tick();
    expect(accessSource.getSnapshot()?.plan).toBe("pro");
    unsubscribe();
  });
});
