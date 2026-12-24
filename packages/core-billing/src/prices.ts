/**
 * The plan picker's prices: the provider catalog from GET /billing/prices,
 * cached by the background in storage.local.prices and read by usePrices.
 * No amount lives in the extension: site.config.ts names the plans (lookup
 * key and display name), and the provider says what they cost. The picker
 * renders the cache while the background refreshes it once it is older than
 * an hour.
 */
import type { CatalogPrice } from "./types";

export const PRICES_STORAGE_KEY = "prices";

/** A price change reaches every install within this age: the picker's open refetches an older cache. */
const PRICES_MAX_AGE_MS = 60 * 60 * 1000;

export interface PricesCache {
  /** Epoch ms of the fetch that produced `prices`. */
  fetchedAt: number;
  prices: CatalogPrice[];
}

const INTERVALS: ReadonlySet<string> = new Set(["day", "week", "month", "year"]);

/** Validates one stored or fetched row; null drops it. */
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
 * Providers count these currencies in whole units or thousandths, and every
 * other one in cents (https://docs.stripe.com/currencies#zero-decimal). Intl
 * disagrees: it knows no cents for RSD, ISK or UGX, where 49900 means 499.
 */
const WHOLE_UNITS = new Set("bif clp djf gnf jpy kmf krw mga pyg rwf vnd vuv xaf xof xpf".split(" "));
const THOUSANDTHS = new Set("bhd jod kwd omr tnd".split(" "));

/** 499 + "usd" is "$4.99" in the viewer's locale; a whole amount drops the cents ("$79"). */
function formatAmount(amount: number, currency: string, locale?: string): string {
  const digits = WHOLE_UNITS.has(currency) ? 0 : THOUSANDTHS.has(currency) ? 3 : 2;
  const major = amount / 10 ** digits;
  const fraction = Number.isInteger(major) ? 0 : digits;
  const code = currency.toUpperCase();
  try {
    return new Intl.NumberFormat(locale, {
      style: "currency",
      currency: code,
      minimumFractionDigits: fraction,
      maximumFractionDigits: fraction,
    }).format(major);
  } catch {
    return `${major.toFixed(fraction)} ${code}`;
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

/** The picker's words for one price, derived from it so they cannot drift from the amount. */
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
