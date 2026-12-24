import { expect, it } from "vitest";
import { planCopy } from "../src/prices";
import {
  deriveBillingState,
  FREE_ENTITLEMENTS,
  normalizeSnapshot,
  type BillingState,
  type EntitlementSnapshot,
} from "../src/types";

it("normalizeSnapshot never reads junk as paid", () => {
  for (const junk of [undefined, null, "nope"]) expect(normalizeSnapshot(junk)).toEqual(FREE_ENTITLEMENTS);
  expect(normalizeSnapshot({ paid: "yes" }).paid).toBe(false);
  expect(normalizeSnapshot({ status: "bogus" }).status).toBeNull();
});

it("deriveBillingState: the states matrix", () => {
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
  for (const [overrides, expected] of table) {
    expect(deriveBillingState({ ...FREE_ENTITLEMENTS, ...overrides }), JSON.stringify(overrides)).toBe(expected);
  }
});

it("a price reads right in currencies without cents, with thousandths, and where Intl counts differently", () => {
  const price = (amount: number, currency: string) =>
    planCopy(
      { lookupKey: "p", amount, currency, interval: null, intervalCount: 1, credits: null, monthlyCredits: null },
      "en-US",
    ).headline.replace(/\s/g, " ");
  expect(price(499, "usd")).toBe("$4.99");
  expect(price(7900, "usd")).toBe("$79");
  expect(price(500, "jpy")).toBe("¥500");
  expect(price(1500, "kwd")).toBe("KWD 1.500");
  expect(price(49900, "rsd")).toBe("RSD 499");
});
