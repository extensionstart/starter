/**
 * The extension's view of the entitlements the billing webhook writes on the
 * server (Firestore customers/{uid}, or the Supabase customers table).
 *
 * The background mirrors the latest snapshot into chrome.storage.local.
 * While offline, or before the entitlement watcher reconnects after a
 * worker wake, the hooks keep serving that last snapshot, so access degrades
 * gracefully instead of locking. Anything that must not run on a stale
 * entitlement (spending credits, metered calls) is enforced on the server,
 * never in the extension.
 */

// The `mirror:core-billing:*` blocks are hand-copied into
// backend/functions/src/billing/types.ts, because that package deploys
// standalone and cannot import workspace TS. This file is the source of
// truth: backend/functions/test/type-parity.test.ts fails when the code in a
// block pair drifts (comments and whitespace may differ).

// mirror:core-billing:start entitlement-status
export type EntitlementStatus = "trialing" | "active" | "past_due" | "canceled" | "lifetime" | "refunded";
// mirror:core-billing:end entitlement-status

export interface EntitlementSnapshot {
  // mirror:core-billing:start entitlement-fields
  /** The canonical entitlement key, also mirrored into the ID token's claims. */
  paid: boolean;
  /** Price lookup_key of the active plan, null when free. */
  plan: string | null;
  status: EntitlementStatus | null;
  /** Epoch ms; null for lifetime/free. */
  currentPeriodEnd: number | null;
  cancelAtPeriodEnd: boolean;
  /**
   * The spendable credit balance (monthly allowance plus rollover packs),
   * decremented on the server by POST /credits/consume. null = credits not in use.
   */
  creditsRemaining: number | null;
  /**
   * The monthly credits included in the active metered plan (the meter's
   * denominator), reset each cycle by the invoice.paid webhook. null = no
   * metered plan (a pack-only balance renders without a cap).
   */
  creditsAllowance: number | null;
  /** The server's trial-once flag. Offer a card trial only while it is false. */
  trialUsed: boolean;
  updatedAt: number;
  // mirror:core-billing:end entitlement-fields
}

export const FREE_ENTITLEMENTS: EntitlementSnapshot = {
  // mirror:core-billing:start entitlement-defaults
  paid: false,
  plan: null,
  status: null,
  currentPeriodEnd: null,
  cancelAtPeriodEnd: false,
  creditsRemaining: null,
  creditsAllowance: null,
  trialUsed: false,
  updatedAt: 0,
  // mirror:core-billing:end entitlement-defaults
};

/** The storage.local key the background mirrors the snapshot into. */
export const ENTITLEMENTS_STORAGE_KEY = "entitlements";

const STATUSES: ReadonlySet<string> = new Set(["trialing", "active", "past_due", "canceled", "lifetime", "refunded"]);

/** Reads an untrusted stored or server value as a snapshot; anything malformed falls back to the free plan's values. */
export function normalizeSnapshot(raw: unknown): EntitlementSnapshot {
  if (typeof raw !== "object" || raw === null) return FREE_ENTITLEMENTS;
  const source = raw as Record<string, unknown>;
  return {
    paid: source["paid"] === true,
    plan: typeof source["plan"] === "string" ? source["plan"] : null,
    status:
      typeof source["status"] === "string" && STATUSES.has(source["status"])
        ? (source["status"] as EntitlementStatus)
        : null,
    currentPeriodEnd: typeof source["currentPeriodEnd"] === "number" ? source["currentPeriodEnd"] : null,
    cancelAtPeriodEnd: source["cancelAtPeriodEnd"] === true,
    creditsRemaining: typeof source["creditsRemaining"] === "number" ? source["creditsRemaining"] : null,
    creditsAllowance: typeof source["creditsAllowance"] === "number" ? source["creditsAllowance"] : null,
    trialUsed: source["trialUsed"] === true,
    updatedAt: typeof source["updatedAt"] === "number" ? source["updatedAt"] : 0,
  };
}

/** The states-matrix key every billing surface renders from. */
export type BillingState = "free" | "trial" | "active" | "past_due" | "cancel_pending" | "lifetime";

export function deriveBillingState(snapshot: EntitlementSnapshot): BillingState {
  switch (snapshot.status) {
    case "lifetime":
      return "lifetime";
    case "trialing":
      return snapshot.cancelAtPeriodEnd ? "cancel_pending" : "trial";
    case "active":
      return snapshot.cancelAtPeriodEnd ? "cancel_pending" : "active";
    case "past_due":
      return "past_due";
    default:
      return "free";
  }
}

/**
 * One purchasable price of the provider catalog, as GET /billing/prices
 * returns it and the background caches it in storage.local.prices.
 */
export interface CatalogPrice {
  // mirror:core-billing:start catalog-price
  /** The kit's plan key: the price's lookup_key, or a metadata field where the provider has none. */
  lookupKey: string;
  /** Smallest currency unit, e.g. 499 for $4.99. */
  amount: number;
  /** ISO 4217, lowercase. */
  currency: string;
  /** null for one-time prices. */
  interval: "day" | "week" | "month" | "year" | null;
  /** Billing period length in intervals (1 = every month). */
  intervalCount: number;
  /** Credit-pack size from price metadata (`credits`); null otherwise. */
  credits: number | null;
  /** Monthly allowance from price metadata (`monthly_credits`); null otherwise. */
  monthlyCredits: number | null;
  // mirror:core-billing:end catalog-price
}
