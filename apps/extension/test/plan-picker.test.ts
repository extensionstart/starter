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
  it("offers a paid account credit packs only: no second subscription, no Lifetime on top", () => {
    expect(offeredPlans(PLANS, CATALOG, true).map((plan) => plan.lookupKey)).toEqual(["credits_500"]);
  });

  it("offers what lifts the wall: Pro plans for a Pro wall, packs for a credits wall, everything on Upgrade", () => {
    const keys = (offer: "all" | "pro" | "credits") =>
      offeredPlans(PLANS, CATALOG, false, offer).map((plan) => plan.lookupKey);
    expect(keys("pro")).toEqual(["premium_monthly", "premium_lifetime"]);
    expect(keys("credits")).toEqual(["credits_500"]);
    expect(keys("all")).toEqual(["premium_monthly", "premium_lifetime", "credits_500"]);
  });
});
