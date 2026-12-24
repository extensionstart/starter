import { describe, expect, it, vi } from "vitest";
import { definePaywall, PAYWALL_STATE_KEY, type PaywallOptions } from "../src/paywall";
import type { PaywallConfig } from "../src/config";
import { DAY_MS, type Identity } from "../src/evaluator";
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

  it("a no-card trial added in an update starts with the update, not at the install", async () => {
    const withTrial = { ...CONFIG, trial: { days: 14 } };
    const now = () => NOW + 100 * DAY_MS;
    await make().ready; // installed while the config had no trial
    const updated = make(MEMBER, { now }, withTrial);
    expect(await updated.snapshot()).toMatchObject({ plan: "pro", trialEndsAt: NOW + 114 * DAY_MS });
    // State from a kit older than `trialStartedAt`: that trial has run since the install.
    chromeMock.local.data[PAYWALL_STATE_KEY] = { installedAt: NOW };
    const older = make(MEMBER, { now }, withTrial);
    expect(await older.snapshot()).toMatchObject({ plan: "free", trialEndsAt: NOW + 14 * DAY_MS });
  });

  it("switched off, nothing is gated: a credit feature runs without spending", async () => {
    const consumeCredits = vi.fn(async () => ({ ok: true, balance: 0 }));
    const off = make(GUEST, { enabled: false, consumeCredits });
    for (const feature of ["export", "image"]) {
      expect(await off.access(feature)).toMatchObject({ verdict: { allowed: true }, wall: null });
    }
    expect(consumeCredits).not.toHaveBeenCalled();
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

  it("an exhausted server answer walls with the fresh balance; no answer is an error, not a silent no", async () => {
    const exhausted = make({ ...MEMBER, credits: 10 }, { consumeCredits: async () => ({ ok: false, balance: 0 }) });
    const walled = await exhausted.access("image");
    expect(walled.verdict).toMatchObject({ allowed: false, reason: "credits" });
    expect(walled.wall).toMatchObject({ reason: "credits", feature: "image" });

    const offline = make({ ...MEMBER, credits: 10 }, { consumeCredits: async () => ({ ok: false, balance: null }) });
    await expect(offline.access("image")).rejects.toThrow();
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
    // A feature that only needs an account: signing in closes its wall.
    expect(await member.revalidate({ reason: "signin", feature: "highlight" })).toBeNull();
  });
});
