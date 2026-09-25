import { describe, expect, it } from "vitest";
import {
  formatAmount,
  isPricesCacheStale,
  normalizeCatalogPrice,
  normalizePricesCache,
  planCopy,
  PRICES_MAX_AGE_MS,
} from "../src/prices";
import type { CatalogPrice } from "../src/types";

const row = (over: Partial<CatalogPrice> = {}): CatalogPrice => ({
  lookupKey: "premium_monthly",
  amount: 499,
  currency: "usd",
  interval: "month",
  intervalCount: 1,
  credits: null,
  monthlyCredits: null,
  ...over,
});

describe("catalog normalization", () => {
  it("keeps well-formed rows (currency lowercased) and drops the rest", () => {
    expect(normalizeCatalogPrice(row({ currency: "USD" }))).toEqual(row());
    expect(normalizeCatalogPrice({ lookupKey: "", amount: 1, currency: "usd" })).toBeNull();
    expect(normalizeCatalogPrice({ lookupKey: "k", amount: "499", currency: "usd" })).toBeNull();
    expect(normalizeCatalogPrice(null)).toBeNull();
    expect(
      normalizeCatalogPrice({ lookupKey: "k", amount: 499, currency: "usd", interval: "fortnight" }),
    ).toMatchObject({ interval: null, intervalCount: 1, credits: null, monthlyCredits: null });
  });

  it("normalizes the stored cache, tolerating a bad row", () => {
    expect(normalizePricesCache({ fetchedAt: 5, prices: [row(), { junk: true }] })).toEqual({
      fetchedAt: 5,
      prices: [row()],
    });
    expect(normalizePricesCache({ prices: [] })).toBeNull();
    expect(normalizePricesCache(undefined)).toBeNull();
  });

  it("is stale when absent or older than the max age", () => {
    expect(isPricesCacheStale(null)).toBe(true);
    expect(isPricesCacheStale({ fetchedAt: 1000, prices: [] }, 1000 + PRICES_MAX_AGE_MS + 1)).toBe(true);
    expect(isPricesCacheStale({ fetchedAt: 1000, prices: [] }, 1000 + PRICES_MAX_AGE_MS - 1)).toBe(false);
  });
});

describe("formatAmount", () => {
  it("renders minor units in the currency's format, dropping .00", () => {
    expect(formatAmount(499, "usd", "en-US")).toBe("$4.99");
    expect(formatAmount(9900, "usd", "en-US")).toBe("$99");
    expect(formatAmount(500, "jpy", "en-US")).toBe("¥500");
  });
});

describe("planCopy", () => {
  it("monthly", () => {
    expect(planCopy(row(), "en-US")).toEqual({
      headline: "$4.99",
      cadence: "/mo",
      note: expect.stringMatching(/monthly/i),
      cta: expect.stringMatching(/monthly/i),
    });
  });

  it("yearly shows the per-month equivalent and the yearly total", () => {
    expect(planCopy(row({ lookupKey: "premium_yearly", amount: 3999, interval: "year" }), "en-US")).toEqual({
      headline: "$3.33",
      cadence: "/mo",
      note: expect.stringContaining("$39.99"),
      cta: expect.stringMatching(/yearly/i),
    });
  });

  it("lifetime", () => {
    expect(planCopy(row({ amount: 9900, interval: null }), "en-US")).toEqual({
      headline: "$99",
      cadence: "",
      note: expect.stringMatching(/one-time/i),
      cta: expect.stringMatching(/lifetime/i),
    });
  });

  it("credit pack", () => {
    expect(planCopy(row({ amount: 499, interval: null, credits: 500 }), "en-US")).toEqual({
      headline: "$4.99",
      cadence: "",
      note: expect.stringContaining("500"),
      cta: expect.stringContaining("500"),
    });
  });

  it("metered monthly", () => {
    expect(planCopy(row({ amount: 999, monthlyCredits: 1000 }), "en-US")).toEqual({
      headline: "$9.99",
      cadence: "/mo",
      note: expect.stringContaining("1,000"),
      cta: expect.stringMatching(/monthly/i),
    });
  });

  it("every 3 months", () => {
    expect(planCopy(row({ amount: 1200, intervalCount: 3 }), "en-US")).toEqual({
      headline: "$12",
      cadence: "",
      note: expect.stringMatching(/\b3 months\b/),
      cta: expect.any(String),
    });
  });
});
