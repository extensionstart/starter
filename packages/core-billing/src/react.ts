/**
 * React views of the two snapshots the background writes to
 * storage.local: the entitlements (background/entitlements.ts) and the
 * plan picker's prices (background/prices.ts, which says how they are
 * cached). No component talks to the backend or the billing API directly.
 * `loading` is true until the first storage read resolves; while offline
 * the stored snapshot stays, which is the offline grace.
 */
import { useSyncExternalStore } from "react";
import { defineStorageView } from "@extensionstart/core-ext";
import { normalizePricesCache, PRICES_STORAGE_KEY, type PricesCache } from "./prices";
import {
  deriveBillingState,
  ENTITLEMENTS_STORAGE_KEY,
  FREE_ENTITLEMENTS,
  normalizeSnapshot,
  type BillingState,
  type EntitlementSnapshot,
} from "./types";

const entitlementsSource = defineStorageView<{ loading: boolean; snapshot: EntitlementSnapshot }>(
  ENTITLEMENTS_STORAGE_KEY,
  (raw) => ({ loading: false, snapshot: normalizeSnapshot(raw) }),
  { initial: { loading: true, snapshot: FREE_ENTITLEMENTS } },
);

const pricesSource = defineStorageView<{ loading: boolean; cache: PricesCache | null }>(
  PRICES_STORAGE_KEY,
  (raw) => ({ loading: false, cache: normalizePricesCache(raw) }),
  { initial: { loading: true, cache: null } },
);

/** The stored snapshot, or the free plan when signed out or never purchased. */
export function useEntitlements(): { loading: boolean; snapshot: EntitlementSnapshot } {
  return useSyncExternalStore(entitlementsSource.subscribe, entitlementsSource.getSnapshot);
}

/** The canonical gated check: `const { entitled } = useEntitlement("paid")`. */
export function useEntitlement(key: "paid" = "paid"): { entitled: boolean; loading: boolean } {
  const { loading, snapshot } = useEntitlements();
  return { entitled: snapshot[key], loading };
}

/** The states-matrix key (free/trial/active/past_due/cancel_pending/lifetime). */
export function useBillingState(): { state: BillingState; loading: boolean } {
  const { loading, snapshot } = useEntitlements();
  return { state: deriveBillingState(snapshot), loading };
}

/** The cached provider catalog; `cache` is null until the first fetch landed. */
export function usePrices(): { loading: boolean; cache: PricesCache | null } {
  return useSyncExternalStore(pricesSource.subscribe, pricesSource.getSnapshot);
}
