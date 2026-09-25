/**
 * The plan picker's prices: the provider catalog (GET /billing/prices),
 * cached by the background in storage.local.prices (usePrices reads it).
 * Nothing in the extension holds an amount: site.config.ts names the plans
 * (lookup key, display name), the provider says what they cost, and the
 * picker renders the cache while the background refreshes it when it is
 * older than PRICES_MAX_AGE_MS (stale-while-revalidate).
 */
import type { CatalogPrice } from "./types";

export const PRICES_STORAGE_KEY = "prices";

/** Refetched on the picker's open past this age; a price change reaches every install within it. */
export const PRICES_MAX_AGE_MS = 60 * 60 * 1000;

export interface PricesCache {
  /** Epoch ms of the fetch that produced `prices`. */
  fetchedAt: number;
  prices: CatalogPrice[];
}

const INTERVALS: ReadonlySet<string> = new Set(["day", "week", "month", "year"]);

/** Defensive parse of one stored or fetched row; null drops it. */
export function normalizeCatalogPrice(raw: unknown): CatalogPrice | null {
  if (typeof raw !== "object" || raw === null) return null;
  const source = raw as Record<string, unknown>;
  const lookupKey = source["lookupKey"];
  const amount = source["amount"];
  const currency = source["currency"];
  if (typeof lookupKey !== "string" || lookupKey === "") return null;
  if (typeof amount !== "number" || !Number.isFinite(amount) || amount < 0) return null;
  if (typeof currency !== "string" || currency === "") return null;
  const interval =
    typeof source["interval"] === "string" && INTERVALS.has(source["interval"])
      ? (source["interval"] as CatalogPrice["interval"])
      : null;
  const count = source["intervalCount"];
  const credits = source["credits"];
  const monthlyCredits = source["monthlyCredits"];
  return {
    lookupKey,
    amount,
    currency: currency.toLowerCase(),
    interval,
    intervalCount: interval !== null && typeof count === "number" && count >= 1 ? Math.floor(count) : 1,
    credits: typeof credits === "number" && credits >= 0 ? credits : null,
    monthlyCredits: typeof monthlyCredits === "number" && monthlyCredits >= 0 ? monthlyCredits : null,
  };
}

/** The stored cache, or null when absent or unreadable. */
export function normalizePricesCache(raw: unknown): PricesCache | null {
  if (typeof raw !== "object" || raw === null) return null;
  const source = raw as Record<string, unknown>;
  const fetchedAt = source["fetchedAt"];
  const prices = source["prices"];
  if (typeof fetchedAt !== "number" || !Array.isArray(prices)) return null;
  return {
    fetchedAt,
    prices: prices.map(normalizeCatalogPrice).filter((price): price is CatalogPrice => price !== null),
  };
}

export function isPricesCacheStale(cache: PricesCache | null, now: number = Date.now()): boolean {
  return cache === null || now - cache.fetchedAt > PRICES_MAX_AGE_MS;
}

/**
 * Minor-unit digits of a currency per Intl (2 for usd, 0 for jpy, 3 for
 * kwd): every provider stores amounts in that unit.
 */
function fractionDigits(currency: string, locale: string | undefined): number {
  try {
    return new Intl.NumberFormat(locale, { style: "currency", currency }).resolvedOptions().maximumFractionDigits ?? 2;
  } catch {
    return 2;
  }
}

/** 499 + "usd" → "$4.99" in the viewer's locale; whole amounts drop the cents ("$99"). */
export function formatAmount(amount: number, currency: string, locale?: string): string {
  const code = currency.toUpperCase();
  const digits = fractionDigits(code, locale);
  const major = amount / 10 ** digits;
  try {
    return new Intl.NumberFormat(locale, {
      style: "currency",
      currency: code,
      minimumFractionDigits: Number.isInteger(major) ? 0 : digits,
      maximumFractionDigits: digits,
    }).format(major);
  } catch {
    return `${major.toFixed(digits)} ${code}`;
  }
}

interface PlanCopy {
  /** The big number: "$4.99", or the per-month equivalent of a yearly price. */
  headline: string;
  /** Suffix after the headline: "/mo", "/yr", "" for one-time. */
  cadence: string;
  /** The line under the plan name. */
  note: string;
  /** Default primary-button label for this plan (a trial CTA may replace it). */
  cta: string;
}

const CADENCE = { day: "/day", week: "/wk", month: "/mo", year: "/yr" } as const;
const ADVERB = { day: "daily", week: "weekly", month: "monthly", year: "yearly" } as const;

/** The picker's copy for one price, derived so it cannot drift from the amount. */
export function planCopy(price: CatalogPrice, locale?: string): PlanCopy {
  const money = (amount: number) => formatAmount(amount, price.currency, locale);
  const count = (n: number) => new Intl.NumberFormat(locale).format(n);

  if (price.interval === null) {
    if (price.credits !== null) {
      return {
        headline: money(price.amount),
        cadence: "",
        note: `${count(price.credits)} credits, they roll over and never expire`,
        cta: `Buy ${count(price.credits)} credits`,
      };
    }
    return { headline: money(price.amount), cadence: "", note: "One-time purchase", cta: "Get lifetime access" };
  }

  const allowance =
    price.monthlyCredits !== null ? `${count(price.monthlyCredits)} credits included every month` : null;
  const single = price.intervalCount === 1;

  if (price.interval === "year" && single) {
    return {
      headline: money(Math.round(price.amount / 12)),
      cadence: "/mo",
      note: allowance ?? `Billed ${money(price.amount)} yearly`,
      cta: "Get yearly plan",
    };
  }
  const every = single ? ADVERB[price.interval] : `every ${price.intervalCount} ${price.interval}s`;
  return {
    headline: money(price.amount),
    cadence: single ? CADENCE[price.interval] : "",
    note: allowance ?? `Billed ${every}`,
    cta: price.interval === "month" && single ? "Get monthly plan" : "Subscribe",
  };
}
