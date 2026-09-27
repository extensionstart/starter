import { describe, expect, it } from "vitest";
import { paywallSource, PAYWALL_STORAGE_KEY } from "../src/storage";
import { chromeMock } from "@extensionstart/core-ext/testing/setup";

const tick = () => new Promise((r) => setTimeout(r, 0));

function setLocal(key: string, value: unknown): Promise<void> {
  return new Promise((resolve) => chromeMock.local.set({ [key]: value }, resolve));
}

describe("paywallSource", () => {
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
});
