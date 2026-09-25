import { describe, expect, it } from "vitest";
import type { CatalogPrice } from "@extensionstart/core-billing";
import { offeredPlans } from "@/components/PlanPicker";

const PLANS = [
  { lookupKey: "premium_monthly", name: "Monthly" },
  { lookupKey: "premium_lifetime", name: "Lifetime" },
  { lookupKey: "credits_500", name: "500 credits" },
];

const price = (lookupKey: string, interval: CatalogPrice["interval"], credits: number | null): CatalogPrice => ({
  lookupKey,
  amount: 499,
  currency: "usd",
  interval,
  intervalCount: 1,
  credits,
  monthlyCredits: null,
});
const CATALOG = {
  status: "ready" as const,
  prices: [
    price("premium_monthly", "month", null),
    price("premium_lifetime", null, null),
    price("credits_500", null, 500),
  ],
};

describe("offeredPlans", () => {
  it("offers every plan to an account without a paid plan", () => {
    expect(offeredPlans(PLANS, CATALOG, false)).toEqual(PLANS);
  });

  it("offers a paid account credit packs only: no second subscription, no Lifetime on top", () => {
    expect(offeredPlans(PLANS, CATALOG, true).map((plan) => plan.lookupKey)).toEqual(["credits_500"]);
  });

  it("shows every plan until the catalog says which ones are packs", () => {
    expect(offeredPlans(PLANS, { status: "loading" }, true)).toEqual(PLANS);
    expect(offeredPlans(PLANS, { status: "unavailable" }, true)).toEqual(PLANS);
  });
});
