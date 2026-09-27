import { describe, expect, it, vi } from "vitest";
import { definePaywall, PAYWALL_STATE_KEY, type PaywallOptions } from "../src/paywall";
import type { PaywallConfig } from "../src/config";
import type { Identity } from "../src/evaluator";
import { chromeMock } from "@extensionstart/core-ext/testing/setup";

const NOW = 1_700_000_000_000;

const GUEST: Identity = { signedIn: false, paid: false, credits: null, creditsAllowance: null };
const MEMBER: Identity = { ...GUEST, signedIn: true };
const PRO: Identity = { ...MEMBER, paid: true };

const CONFIG: PaywallConfig = {
  features: { highlight: "free", summarize: { free: 1, per: "day" }, export: "pro", image: { credits: 2 } },
  prompt: { after: { actions: 2 }, cooldown: "1d" },
};

// setup.ts resets the chrome mock before each test, so every definePaywall
// instance starts from empty storage under the fixed PAYWALL_STATE_KEY.
function make(identity: Identity = MEMBER, overrides: PaywallOptions = {}, config = CONFIG) {
  return definePaywall(config, { getIdentity: () => identity, now: () => NOW, ...overrides });
}

describe("definePaywall", () => {
  it("stamps installedAt on first ready and keeps it afterwards", async () => {
    await make().ready;
    expect((chromeMock.local.data[PAYWALL_STATE_KEY] as { installedAt: number }).installedAt).toBe(NOW);
    chromeMock.local.data[PAYWALL_STATE_KEY] = { installedAt: NOW - 1000 };
    const paywall = make();
    await paywall.ready;
    expect((chromeMock.local.data[PAYWALL_STATE_KEY] as { installedAt: number }).installedAt).toBe(NOW - 1000);
  });

  it("access counts free uses, persists them, and raises the prompt at the threshold", async () => {
    const paywall = make();
    expect((await paywall.access("highlight")).wall).toBeNull();
    const second = await paywall.access("highlight");
    expect(second.verdict.allowed).toBe(true);
    expect(second.wall).toMatchObject({ reason: "prompt" });
    expect((chromeMock.local.data[PAYWALL_STATE_KEY] as { actions: number }).actions).toBe(2);
  });

  it("locked clicks wall every time (intent is never capped); dismiss records it", async () => {
    const paywall = make();
    expect((await paywall.access("export")).wall).toMatchObject({ reason: "pro" });
    await paywall.dismiss({ reason: "pro", feature: "export" });
    expect((await paywall.access("export")).wall).toMatchObject({ reason: "pro" });
    const state = chromeMock.local.data[PAYWALL_STATE_KEY] as { dismissedAt: Record<string, number> };
    expect(state.dismissedAt["pro"]).toBe(NOW);
  });

  it("credit features consume on the server first; the use that spends the last credits runs, then walls", async () => {
    const consume = vi.fn(async () => ({ ok: true, balance: 8 }));
    const funded = make({ ...MEMBER, credits: 10 }, { consumeCredits: consume });
    const spent = await funded.access("image");
    expect(consume).toHaveBeenCalledWith("image", 2);
    expect(spent.verdict).toEqual({ allowed: true, remaining: 8, resetsAt: null });
    expect(spent.wall).toBeNull();

    const paywall = make({ ...MEMBER, credits: 3 }, { consumeCredits: async () => ({ ok: true, balance: 1 }) });
    const result = await paywall.access("image");
    expect(result.verdict).toEqual({ allowed: true, remaining: 1, resetsAt: null });
    expect(result.wall).toMatchObject({ reason: "credits", feature: "image" });
    // No balance on the account: the credits wall, before anything is consumed.
    const consumeCredits = vi.fn(async () => ({ ok: true, balance: null }));
    const unbought = make(MEMBER, { consumeCredits });
    expect((await unbought.access("image")).wall).toMatchObject({ reason: "credits" });
    expect(consumeCredits).not.toHaveBeenCalled();
  });

  it("an exhausted server answer walls with the fresh balance; unreachable denies offline", async () => {
    const exhausted = make({ ...MEMBER, credits: 10 }, { consumeCredits: async () => ({ ok: false, balance: 0 }) });
    const walled = await exhausted.access("image");
    expect(walled.verdict).toMatchObject({ allowed: false, reason: "credits" });
    expect(walled.wall).toMatchObject({ reason: "credits", feature: "image" });

    const offline = make({ ...MEMBER, credits: 10 }, { consumeCredits: async () => ({ ok: false, balance: null }) });
    expect((await offline.access("image")).verdict).toMatchObject({ allowed: false, reason: "offline" });
  });

  it("revalidate clears walls the identity change satisfied", async () => {
    const paywall = make(PRO);
    expect(await paywall.revalidate({ reason: "pro", feature: "export" })).toBeNull();
    expect(await paywall.revalidate({ reason: "signin", chainedFrom: "prompt" })).toBeNull();
    const guest = make(GUEST);
    expect(
      await guest.revalidate({
        reason: "signin",
        feature: "export",
        chainedFrom: "pro",
      }),
    ).toMatchObject({ reason: "signin", chainedFrom: "pro" });
    // Signed in but still free: the chained sign-in wall becomes the paywall it stood for.
    const member = make(MEMBER);
    expect(
      await member.revalidate({
        reason: "signin",
        feature: "export",
        chainedFrom: "pro",
      }),
    ).toMatchObject({ reason: "pro" });
  });
});
