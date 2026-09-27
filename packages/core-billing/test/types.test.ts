import { expect, it } from "vitest";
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
