/**
 * The plan picker's prices, and the single writer of storage.local.prices.
 * Amounts live in the payment provider, never in the bundle: the public
 * GET /billing/prices returns every purchasable price by lookup key, and this
 * module caches the answer. The cache warms on install and browser start; the
 * picker's `billingPrices` message refetches it when it is over an hour old,
 * and the picker shows the cached amounts meanwhile. No alarm: prices only
 * matter while someone is choosing a plan.
 */
import {
  fetchPrices,
  isPricesCacheStale,
  normalizePricesCache,
  PRICES_STORAGE_KEY,
  type PricesCache,
} from "@extensionstart/core-billing";
import { onMessage } from "@/utils/messaging";
import { API_URL } from "@/utils/urls";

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

// At the top level: the first picker open after an install or a browser
// start finds the amounts already cached.
browser.runtime.onInstalled.addListener(() => void refreshPrices());
browser.runtime.onStartup.addListener(() => void refreshPrices());

onMessage("billingPrices", async () => {
  if (!API_URL) {
    console.warn("[billing] WXT_API_URL is not set, so the plan picker has no prices. Deploy the backend and set it.");
    return;
  }
  const stored = await browser.storage.local.get(PRICES_STORAGE_KEY);
  if (isPricesCacheStale(normalizePricesCache(stored[PRICES_STORAGE_KEY]))) await refreshPrices();
});
