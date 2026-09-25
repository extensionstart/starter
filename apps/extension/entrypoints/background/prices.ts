/**
 * The plan picker's prices: the single writer of storage.local.prices.
 *
 * Amounts live in the provider, never in the bundle: GET /billing/prices
 * (public, no token) returns every purchasable price by lookup key, and
 * this module caches it. The cache warms on install and browser start;
 * after that the picker's `billingPrices` refetches it only when it is
 * older than an hour, and the UI renders the cached amounts until the fresh
 * ones land (stale-while-revalidate). No alarm: prices matter at the moment
 * someone decides. Both stacks serve the route, so this lives outside
 * `#backend`.
 */
import {
  fetchPrices,
  isPricesCacheStale,
  normalizePricesCache,
  PRICES_STORAGE_KEY,
  type PricesCache,
} from "@extensionstart/core-billing";
import { onMessage } from "@/utils/messaging";

const API_URL = import.meta.env.WXT_API_URL;
const PREMIUM_ENABLED = import.meta.env.WXT_PREMIUM === "true";

let inFlight: Promise<void> | null = null;

/** Fetch and store. A failure keeps the cache; concurrent callers share one fetch. */
function refreshPrices(): Promise<void> {
  if (!PREMIUM_ENABLED || !API_URL) return Promise.resolve();
  inFlight ??= (async () => {
    try {
      const cache: PricesCache = { fetchedAt: Date.now(), prices: await fetchPrices(API_URL) };
      await browser.storage.local.set({ [PRICES_STORAGE_KEY]: cache });
    } catch (error) {
      console.warn("[billing] prices refresh failed:", error);
    } finally {
      inFlight = null;
    }
  })();
  return inFlight;
}

// Registered at top level: the first picker open after an install or a
// browser start finds the amounts already cached.
browser.runtime.onInstalled.addListener(() => void refreshPrices());
browser.runtime.onStartup.addListener(() => void refreshPrices());

onMessage("billingPrices", async () => {
  const stored = await browser.storage.local.get(PRICES_STORAGE_KEY);
  if (isPricesCacheStale(normalizePricesCache(stored[PRICES_STORAGE_KEY]))) await refreshPrices();
});
