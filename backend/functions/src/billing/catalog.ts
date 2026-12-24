/**
 * Turns a provider's prices into the CatalogPrice list the plan picker
 * renders. Every adapter shares these: providers send credit amounts as
 * metadata strings, amounts sometimes as strings, currencies in either case,
 * and no interval on a one-time price.
 */
import type { CatalogPrice } from "./types.js";

type CatalogInterval = CatalogPrice["interval"];

const INTERVALS: ReadonlySet<string> = new Set(["day", "week", "month", "year"]);

/**
 * A credit amount from provider metadata ("500"): a whole number above 0
 * written as digits, else null ("0", "-5", "12.5", "500abc", "1,000").
 * The catalog and every webhook mapping read it this way, so the picker
 * never shows a pack the webhook would grant differently.
 */
export function parseCredits(value: unknown): number | null {
  if (typeof value === "number") return Number.isSafeInteger(value) && value > 0 ? value : null;
  if (typeof value !== "string" || !/^\s*\d+\s*$/.test(value)) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

/**
 * What a webhook's product or price sells, from the metadata the seller gave
 * it. Null without a lookup key: the kit does not sell it.
 */
export function soldPlan(
  metadata: Record<string, unknown> | null | undefined,
): Pick<CatalogPrice, "lookupKey" | "credits" | "monthlyCredits"> | null {
  const lookupKey = metadata?.["lookup_key"];
  if (typeof lookupKey !== "string") return null;
  return {
    lookupKey,
    credits: parseCredits(metadata?.["credits"]),
    monthlyCredits: parseCredits(metadata?.["monthly_credits"]),
  };
}

/** A provider's interval as the catalog's; unknown or absent is null (one-time). */
function parseInterval(value: string | null | undefined): CatalogInterval {
  return typeof value === "string" && INTERVALS.has(value) ? (value as Exclude<CatalogInterval, null>) : null;
}

export interface CatalogPriceInput {
  lookupKey: string;
  /** Minor units; some providers send them as strings. */
  amount: number | string;
  currency: string;
  interval?: string | null;
  intervalCount?: number | null;
  metadata?: Record<string, string> | null;
}

/** One provider price as the catalog's, or null when it has no usable amount. */
export function toCatalogPrice(input: CatalogPriceInput): CatalogPrice | null {
  const amount = typeof input.amount === "number" ? input.amount : Number(input.amount);
  if (!Number.isFinite(amount) || amount < 0) return null;
  const interval = parseInterval(input.interval);
  return {
    lookupKey: input.lookupKey,
    amount: Math.round(amount),
    currency: input.currency.toLowerCase(),
    interval,
    intervalCount: interval === null ? 1 : Math.max(1, Math.floor(input.intervalCount ?? 1)),
    credits: parseCredits(input.metadata?.["credits"]),
    monthlyCredits: parseCredits(input.metadata?.["monthly_credits"]),
  };
}

/** A provider's prices as the catalog, without the ones that have no usable amount. */
export function toCatalog(inputs: CatalogPriceInput[]): CatalogPrice[] {
  return inputs.flatMap((input) => toCatalogPrice(input) ?? []);
}

/** Stable order for the route body: by lookup key. */
export function sortCatalog(prices: CatalogPrice[]): CatalogPrice[] {
  return [...prices].sort((a, b) => a.lookupKey.localeCompare(b.lookupKey));
}

/**
 * GET /billing/prices is public, so a warm instance answers from the last
 * list for `ttlMs` instead of calling the provider every time. Concurrent
 * misses share one request, and a failure is not cached.
 */
export function cachedPrices(
  load: () => Promise<CatalogPrice[]>,
  ttlMs = 60_000,
  now: () => number = Date.now,
): () => Promise<CatalogPrice[]> {
  let cached: { prices: CatalogPrice[]; at: number } | null = null;
  let pending: Promise<CatalogPrice[]> | null = null;
  return () => {
    if (cached !== null && now() - cached.at < ttlMs) return Promise.resolve(cached.prices);
    pending ??= load()
      .then((prices) => {
        cached = { prices, at: now() };
        return prices;
      })
      .finally(() => {
        pending = null;
      });
    return pending;
  };
}
