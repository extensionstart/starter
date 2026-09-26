/**
 * Client-side entitlement model — the extension's view of the
 * server-written customers/{uid} doc (see backend/functions/src/billing).
 *
 * Offline grace, defined: the background mirrors the latest snapshot into
 * chrome.storage.local; while offline (or before Firestore reconnects after a
 * SW wake) hooks keep serving that last-known snapshot indefinitely — access
 * degrades gracefully instead of hard-locking. Anything that must not run on
 * a stale entitlement (credit burn, metered calls) is enforced server-side
 * against claims/Firestore, never client-side (server-authority principle).
 */

// The `mirror:core-billing:*` blocks below are hand-copied into
// backend/functions/src/billing/types.ts (Firebase packs that package
// standalone — it cannot import workspace TS). This file is the source of
// truth; backend/functions/test/type-parity.test.ts fails when the code
// inside paired blocks drifts (comments/whitespace ignored).

// mirror:core-billing:start entitlement-status
export type EntitlementStatus = "trialing" | "active" | "past_due" | "canceled" | "lifetime" | "refunded";
// mirror:core-billing:end entitlement-status

export interface EntitlementSnapshot {
  // mirror:core-billing:start entitlement-fields
  /** THE canonical entitlement key — mirrored into ID-token claims. */
  paid: boolean;
  /** Price lookup_key of the active plan, null when free. */
  plan: string | null;
  status: EntitlementStatus | null;
  /** Epoch ms; null for lifetime/free. */
  currentPeriodEnd: number | null;
  cancelAtPeriodEnd: boolean;
  /**
   * Total spendable credit balance (monthly allowance + rollover packs),
   * decremented server-side via POST /credits/consume. null = credits not in use.
   */
  creditsRemaining: number | null;
  /**
   * Included monthly credits of the active metered plan (the CreditMeter
   * denominator), reset each cycle by the invoice.paid webhook. null = no
   * metered plan (pack-only balances render without a cap).
   */
  creditsAllowance: number | null;
  /** Server-enforced trial-once flag — drive "free trial" CTAs from this. */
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

/** Defensive merge of an untrusted doc shape over the free defaults. */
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
    // Absent on snapshots written before credits shipped — null keeps them valid.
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
 * One purchasable price of the provider catalog, as the background caches
 * it in storage.local.prices from GET /billing/prices. The server's copy
 * lives in backend/functions/src/billing/types.ts (mirrored block); the
 * amount is in the currency's smallest unit, the way providers store it.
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
