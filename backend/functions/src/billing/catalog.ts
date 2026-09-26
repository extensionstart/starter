/**
 * Catalog helpers every provider adapter shares: credit amounts live in
 * provider price metadata as strings, currencies arrive in either case,
 * amounts may arrive as strings, and a one-time price has no interval. The
 * output is the CatalogPrice the extension renders (types.ts, mirrored in
 * packages/core-billing).
 */
import type { CatalogPrice } from "./types.js";

export type CatalogInterval = CatalogPrice["interval"];

const INTERVALS: ReadonlySet<string> = new Set(["day", "week", "month", "year"]);

/**
 * A credit amount from provider metadata ("500"), read one way by the
 * picker's catalog and by every adapter's webhook mapping: a whole number
 * above 0 written as digits. Anything else ("0", "-5", "12.5", "500abc",
 * "1,000", absent) is no credit amount, so the picker never shows a pack
 * the webhook would grant differently.
 */
export function parseCredits(value: unknown): number | null {
  if (typeof value === "number") return Number.isSafeInteger(value) && value > 0 ? value : null;
  if (typeof value !== "string" || !/^\s*\d+\s*$/.test(value)) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

/** Provider interval string → the catalog union; unknown or absent → null (one-time). */
export function parseInterval(value: string | null | undefined): CatalogInterval {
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

/** Normalize one provider price; null when it has no usable amount. */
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

/** Normalize a provider's catalog rows, dropping the ones without a usable amount. */
export function toCatalog(inputs: CatalogPriceInput[]): CatalogPrice[] {
  return inputs.flatMap((input) => toCatalogPrice(input) ?? []);
}

/** Stable order for the route body: by lookup key. */
export function sortCatalog(prices: CatalogPrice[]): CatalogPrice[] {
  return [...prices].sort((a, b) => a.lookupKey.localeCompare(b.lookupKey));
}

/**
 * GET /billing/prices is public and every call would reach the provider
 * API, so a warm instance answers from the last list for `ttlMs`.
 * Concurrent misses share one request, and a failure is not kept: the
 * next call asks the provider again.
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
