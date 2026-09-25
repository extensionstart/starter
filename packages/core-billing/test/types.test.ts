import { describe, expect, it } from "vitest";
import {
  deriveBillingState,
  FREE_ENTITLEMENTS,
  normalizeSnapshot,
  type BillingState,
  type EntitlementSnapshot,
} from "../src/types";

function snap(overrides: Partial<EntitlementSnapshot>): EntitlementSnapshot {
  return { ...FREE_ENTITLEMENTS, ...overrides };
}

describe("normalizeSnapshot", () => {
  it("returns free defaults for junk input", () => {
    expect(normalizeSnapshot(undefined)).toEqual(FREE_ENTITLEMENTS);
    expect(normalizeSnapshot(null)).toEqual(FREE_ENTITLEMENTS);
    expect(normalizeSnapshot("nope")).toEqual(FREE_ENTITLEMENTS);
  });

  it("keeps known fields, drops unknown status values", () => {
    const normalized = normalizeSnapshot({
      paid: true,
      plan: "premium_monthly",
      status: "active",
      currentPeriodEnd: 123,
      cancelAtPeriodEnd: true,
      creditsRemaining: 5,
      updatedAt: 456,
      extra: "ignored",
    });
    expect(normalized).toEqual({
      paid: true,
      plan: "premium_monthly",
      status: "active",
      currentPeriodEnd: 123,
      cancelAtPeriodEnd: true,
      creditsRemaining: 5,
      creditsAllowance: null,
      trialUsed: false,
      updatedAt: 456,
    });
    expect(normalizeSnapshot({ trialUsed: true }).trialUsed).toBe(true);
    expect(normalizeSnapshot({ status: "bogus" }).status).toBeNull();
  });

  it("treats non-boolean paid as false", () => {
    expect(normalizeSnapshot({ paid: "yes" }).paid).toBe(false);
  });

  it("credits fields: backward compatible with pre-credits snapshots", () => {
    // A snapshot written before credits shipped has neither field — both
    // normalize to null (credits not in use), nothing throws.
    const legacy = normalizeSnapshot({ paid: true, status: "active", updatedAt: 1 });
    expect(legacy.creditsRemaining).toBeNull();
    expect(legacy.creditsAllowance).toBeNull();

    const metered = normalizeSnapshot({ creditsRemaining: 400, creditsAllowance: 1000 });
    expect(metered.creditsRemaining).toBe(400);
    expect(metered.creditsAllowance).toBe(1000);
    // Junk values fall back to null, never NaN.
    expect(normalizeSnapshot({ creditsAllowance: "1000" }).creditsAllowance).toBeNull();
  });
});

describe("deriveBillingState — states matrix", () => {
  const table: Array<[Partial<EntitlementSnapshot>, BillingState]> = [
    [{}, "free"],
    [{ status: "trialing" }, "trial"],
    [{ status: "trialing", cancelAtPeriodEnd: true }, "cancel_pending"],
    [{ status: "active" }, "active"],
    [{ status: "active", cancelAtPeriodEnd: true }, "cancel_pending"],
    [{ status: "past_due" }, "past_due"],
    [{ status: "lifetime" }, "lifetime"],
    [{ status: "canceled" }, "free"],
    [{ status: "refunded" }, "free"],
  ];
  it.each(table)("%j → %s", (overrides, expected) => {
    expect(deriveBillingState(snap(overrides))).toBe(expected);
  });
});
