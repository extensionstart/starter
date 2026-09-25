import { describe, expect, it } from "vitest";
import { cachedPrices, parseCredits, parseInterval, sortCatalog, toCatalogPrice } from "../src/billing/catalog.js";
import type { CatalogPrice } from "../src/billing/types.js";

describe("catalog helpers", () => {
  it("normalizes a recurring price, credits from metadata, currency lowercased", () => {
    expect(
      toCatalogPrice({
        lookupKey: "premium_metered_monthly",
        amount: 999,
        currency: "USD",
        interval: "month",
        intervalCount: 1,
        metadata: { monthly_credits: "1000" },
      }),
    ).toEqual({
      lookupKey: "premium_metered_monthly",
      amount: 999,
      currency: "usd",
      interval: "month",
      intervalCount: 1,
      credits: null,
      monthlyCredits: 1000,
    });
  });

  it("one-time prices have no interval and a count of 1; string amounts parse (Paddle)", () => {
    expect(
      toCatalogPrice({ lookupKey: "credits_pack_small", amount: "499", currency: "usd", metadata: { credits: "500" } }),
    ).toMatchObject({ amount: 499, interval: null, intervalCount: 1, credits: 500, monthlyCredits: null });
  });

  it("keeps a multi-interval period", () => {
    expect(
      toCatalogPrice({ lookupKey: "quarterly", amount: 1200, currency: "usd", interval: "month", intervalCount: 3 }),
    ).toMatchObject({ interval: "month", intervalCount: 3 });
  });

  it("drops prices without a usable amount", () => {
    expect(toCatalogPrice({ lookupKey: "k", amount: "n/a", currency: "usd" })).toBeNull();
    expect(toCatalogPrice({ lookupKey: "k", amount: -1, currency: "usd" })).toBeNull();
  });

  it("parses credits and intervals defensively", () => {
    expect(parseCredits("500")).toBe(500);
    expect(parseCredits(" 500 ")).toBe(500);
    expect(parseCredits(2000)).toBe(2000);
    expect(parseCredits("")).toBeNull();
    expect(parseCredits("x")).toBeNull();
    expect(parseCredits(undefined)).toBeNull();
    expect(parseInterval("year")).toBe("year");
    expect(parseInterval("fortnight")).toBeNull();
    expect(parseInterval(null)).toBeNull();
  });

  it("sorts by lookup key", () => {
    const b = toCatalogPrice({ lookupKey: "b", amount: 1, currency: "usd" });
    const a = toCatalogPrice({ lookupKey: "a", amount: 1, currency: "usd" });
    expect(sortCatalog([b as NonNullable<typeof b>, a as NonNullable<typeof a>]).map((p) => p.lookupKey)).toEqual([
      "a",
      "b",
    ]);
  });
});

describe("parseCredits: one reading for the picker and the webhooks", () => {
  // The catalog used to show "0" as a 0-credit pack and "500abc" as none,
  // while the webhooks read "0" as none and "500abc" as 500.
  it.each(["0", "-5", "12.5", "500abc", "1,000", "1e3", "0x10"])("%j is no credit amount", (value) => {
    expect(parseCredits(value)).toBeNull();
  });

  it("the catalog and the Stripe mapping agree on a malformed pack", async () => {
    const { mapEvent } = await import("../src/billing/stripe-adapter.js");
    const price = toCatalogPrice({ lookupKey: "pack", amount: 499, currency: "usd", metadata: { credits: "500abc" } });
    expect(price?.credits).toBeNull(); // the picker shows no pack…
    const deltas = mapEvent({
      id: "evt_1",
      type: "checkout.session.completed",
      created: 1,
      data: { object: { mode: "payment", client_reference_id: "u1", metadata: { uid: "u1", credits: "500abc" } } },
    });
    expect(deltas[0]?.credits).toBeUndefined(); // …and the webhook grants none
  });
});

describe("cachedPrices", () => {
  const LIST: CatalogPrice[] = [
    {
      lookupKey: "premium_monthly",
      amount: 499,
      currency: "usd",
      interval: "month",
      intervalCount: 1,
      credits: null,
      monthlyCredits: null,
    },
  ];

  function harness() {
    let clock = 0;
    let calls = 0;
    let fail = false;
    const prices = cachedPrices(
      () => {
        calls += 1;
        return fail ? Promise.reject(new Error("provider down")) : Promise.resolve(LIST);
      },
      60_000,
      () => clock,
    );
    return {
      prices,
      calls: () => calls,
      advance: (ms: number) => void (clock += ms),
      failNext: (value: boolean) => void (fail = value),
    };
  }

  it("answers from the last list for a minute, then asks the provider again", async () => {
    const h = harness();
    await expect(h.prices()).resolves.toBe(LIST);
    h.advance(59_000);
    await h.prices();
    expect(h.calls()).toBe(1);
    h.advance(1_000);
    await h.prices();
    expect(h.calls()).toBe(2);
  });

  it("concurrent misses share one provider request", async () => {
    const h = harness();
    await Promise.all([h.prices(), h.prices(), h.prices()]);
    expect(h.calls()).toBe(1);
  });

  it("does not keep a failure", async () => {
    const h = harness();
    h.failNext(true);
    await expect(h.prices()).rejects.toThrow("provider down");
    h.failNext(false);
    await expect(h.prices()).resolves.toBe(LIST);
    expect(h.calls()).toBe(2);
  });
});
