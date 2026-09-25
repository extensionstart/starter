import { describe, expect, it, vi } from "vitest";
import { definePaywall, PAYWALL_STATE_KEY, type PaywallOptions } from "../src/paywall";
import type { PaywallConfig } from "../src/config";
import type { Identity } from "../src/evaluator";
import { chromeMock } from "@extensionstart/core-ext/testing/setup";

const NOW = 1_700_000_000_000;
const DAY_MS = 86_400_000;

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

  it("dismissing a chained sign-in wall silences the prompt it stood in front of", async () => {
    let now = NOW;
    const paywall = make(GUEST, { now: () => now });
    await paywall.access("highlight");
    const nudge = (await paywall.access("highlight")).wall;
    expect(nudge).toMatchObject({ reason: "signin", chainedFrom: "prompt" });
    await paywall.dismiss(nudge!);
    expect((await paywall.access("highlight")).wall).toBeNull();
    now = NOW + DAY_MS + 1;
    expect((await paywall.access("highlight")).wall).toMatchObject({ reason: "signin", chainedFrom: "prompt" });
  });

  it("the trial-ended wall shows once: its dismissal is recorded under trialEnded", async () => {
    let now = NOW;
    const paywall = make(MEMBER, { now: () => now }, { ...CONFIG, trial: { days: 7 }, prompt: false });
    await paywall.ready; // installedAt is stamped at NOW; then the trial runs out
    now = NOW + 7 * DAY_MS;
    const wall = await paywall.sessionStart();
    expect(wall).toMatchObject({ reason: "trialEnded" });
    await paywall.dismiss(wall!);
    expect(await paywall.sessionStart()).toBeNull();
    const state = chromeMock.local.data[PAYWALL_STATE_KEY] as { dismissedAt: Record<string, number> };
    expect(state.dismissedAt["trialEnded"]).toBe(NOW + 7 * DAY_MS);
  });

  it("sessionStart and open evaluate the prompt without counting", async () => {
    let now = NOW;
    const paywall = make(MEMBER, { now: () => now }, { ...CONFIG, prompt: { after: { days: 3 } } });
    expect(await paywall.sessionStart()).toBeNull();
    now = NOW + 4 * DAY_MS;
    expect(await paywall.sessionStart()).toMatchObject({ reason: "prompt" });
    expect(await paywall.open()).toMatchObject({ reason: "prompt" });
    expect((chromeMock.local.data[PAYWALL_STATE_KEY] as { actions: number }).actions).toBe(0);
  });

  it("credit features consume through the injected callback", async () => {
    const consumeCredits = vi.fn(async () => ({ ok: true, balance: 8 }));
    const paywall = make({ ...MEMBER, credits: 10 }, { consumeCredits });
    const result = await paywall.access("image");
    expect(consumeCredits).toHaveBeenCalledWith("image", 2);
    expect(result.verdict).toEqual({ allowed: true, remaining: 8, resetsAt: null });
    expect(result.wall).toBeNull();
  });

  it("the use that spends the last credits runs, and the out-of-credits wall follows it", async () => {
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

  it("throws when a credit feature has no consumer wired", async () => {
    await expect(make({ ...MEMBER, credits: 10 }).access("image")).rejects.toThrow(/consumeCredits/);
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

  it("enabled: false runs everything free and never walls", async () => {
    const paywall = make(GUEST, { enabled: false });
    expect((await paywall.access("export")).verdict.allowed).toBe(true);
    expect(await paywall.open()).toBeNull();
    expect((await paywall.snapshot()).plan).toBe("pro");
  });

  it("snapshot and reset", async () => {
    const paywall = make();
    await paywall.access("summarize");
    expect((await paywall.snapshot()).features["summarize"]).toMatchObject({ remaining: 0, limit: 1 });
    await paywall.reset();
    expect((await paywall.snapshot()).features["summarize"]).toMatchObject({ remaining: 1 });
  });
});
