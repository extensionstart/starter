/**
 * The BillingAdapter contract — every payment provider's adapter
 * implements this. Adapters are pure orchestration over injected
 * gateways; entitlement writes happen only in the webhook path (never
 * client-initiated — server-side validation only).
 *
 * Server-side sibling of packages/core-billing (the extension-side client).
 * Lives in backend/functions because Firebase deploys pack this package
 * standalone; keep it dependency-free so it ports to Supabase Edge.
 */

// The `mirror:core-billing:*` blocks below are hand-copies of
// packages/core-billing/src/types.ts (this package can't import workspace TS
// — Firebase packs it standalone). core-billing is the source of truth;
// test/type-parity.test.ts fails when the code inside paired blocks drifts
// (comments and whitespace ignored). Backend-only fields (customerId) live
// OUTSIDE the blocks.

/** Canonical entitlement record — customers/{uid}, written only by webhooks. */
export interface EntitlementDoc {
  // mirror:core-billing:start entitlement-fields
  /** THE canonical entitlement key (claims mirror: { paid: true }). */
  paid: boolean;
  /** Price lookup_key of the active plan, null when free. */
  plan: string | null;
  status: EntitlementStatus | null;
  /** Epoch ms; null for lifetime/free. */
  currentPeriodEnd: number | null;
  /** cancel-pending state: still paid until the period ends. */
  cancelAtPeriodEnd: boolean;
  /**
   * Total spendable credit balance (monthly allowance + rollover packs),
   * decremented server-side via POST /credits/consume. null = this account
   * never held credits, which a consume counts as 0.
   */
  creditsRemaining: number | null;
  /**
   * Included monthly credits of the active metered plan (the CreditMeter
   * denominator), reset by the webhook of each paid period. null = no
   * metered plan (pack-only balances render without a cap).
   */
  creditsAllowance: number | null;
  /** Server-enforced trial-once: set forever after the first trial starts. */
  trialUsed: boolean;
  /** Epoch ms of the event that produced this state (stale-event guard). */
  updatedAt: number;
  // mirror:core-billing:end entitlement-fields

  /** Backend-only (never mirrored to the client snapshot): provider customer
   * id (e.g. Stripe cus_…), set on first checkout. */
  customerId: string | null;
  /**
   * Backend-only: the rollover (purchased-pack) portion of creditsRemaining.
   * The allowance portion is derived (creditsRemaining − packCreditsRemaining);
   * consume spends allowance first, the monthly reset replaces only the
   * allowance portion, so packs roll over — one visible balance, two counters.
   */
  packCreditsRemaining: number;
}

// mirror:core-billing:start entitlement-status
export type EntitlementStatus = "trialing" | "active" | "past_due" | "canceled" | "lifetime" | "refunded";
// mirror:core-billing:end entitlement-status

export const DEFAULT_ENTITLEMENTS: EntitlementDoc = {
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
  customerId: null,
  packCreditsRemaining: 0,
};

/** A stored doc over the defaults: docs written before a field existed still read complete. */
export function hydrateDoc(data: unknown): EntitlementDoc {
  return { ...DEFAULT_ENTITLEMENTS, ...(data as Partial<EntitlementDoc> | undefined) };
}

/**
 * A credit-balance operation carried by a webhook delta. Unlike
 * `patch` (absolute values, stale-guarded), credit ops are RELATIVE or
 * cycle-scoped and always applied — skipping a "stale" grant would lose
 * purchased credits; replay safety comes from event-id dedupe instead.
 */
export interface CreditsOp {
  /**
   * Add purchased pack credits (rolls over across cycles). Negative on
   * refund — the balance clamps at 0.
   */
  grant?: number;
  /**
   * Reset the monthly-allowance portion: creditsRemaining becomes
   * packCreditsRemaining + amount (unused allowance does NOT roll over).
   * null clears the allowance (subscription ended) — packs survive.
   */
  setAllowance?: number | null;
}

/** A webhook-derived state change for one user. */
export interface EntitlementDelta {
  uid: string;
  /** When the provider event occurred (epoch ms) — stale-event guard. */
  occurredAt: number;
  /** Absolute values. Status fields are stale-guarded; a customerId-only
   *  patch is clock-neutral (see applyDelta). */
  patch: Partial<Omit<EntitlementDoc, "updatedAt">>;
  credits?: CreditsOp;
}

/** Outcome of verifying + mapping one webhook request. */
export interface WebhookResult {
  eventId: string;
  /** Empty for events the adapter doesn't act on (still 200 to the provider). */
  deltas: EntitlementDelta[];
}

/**
 * One purchasable price of the provider catalog, as GET /billing/prices
 * returns it and the plan picker renders it. Amounts are in the currency's
 * smallest unit (cents), the way every provider stores them.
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

export interface CheckoutInput {
  uid: string;
  email?: string;
  /** Price lookup_key — never a raw price id in client input. */
  lookupKey: string;
  /** Reuse the existing provider customer when known. */
  customerId?: string;
  /** Server-decided (trial-once): false suppresses the configured trial. */
  trialEligible?: boolean;
  /**
   * Server-decided: the account already holds a paid plan (trialing,
   * active, past_due, or lifetime). A recurring price is then refused with
   * AlreadySubscribedError; a one-time one (a credit pack, Lifetime) is not.
   */
  hasPaidPlan?: boolean;
}

export interface PortalInput {
  uid: string;
  /** Provider customer id when one has been recorded. Stripe requires it
   *  (throws without); an adapter that finds the customer by uid does not. */
  customerId: string | null;
}

/** Case-insensitive header lookup, provider-agnostic (each provider signs
 *  its webhooks in headers of its own; Stripe reads `stripe-signature`). */
export type HeaderReader = (name: string) => string | undefined;

/** Portal requested before any purchase recorded a provider customer. */
export class NoBillingAccountError extends Error {
  constructor() {
    super("[billing] no billing account yet for this user");
    this.name = "NoBillingAccountError";
  }
}

/**
 * The lookup key resolves to nothing purchasable: no price or product
 * carries it, or the one that does is archived. A 409 to the caller (the
 * plan picker says so), never a 500 — the fix is in the provider dashboard
 * or the seed, not in the code.
 */
export class PriceUnavailableError extends Error {
  constructor(lookupKey: string, noun: "price" | "product" = "price") {
    super(`[billing] no ${noun} with lookup_key "${lookupKey}" is purchasable (missing, or archived)`);
    this.name = "PriceUnavailableError";
  }
}

/**
 * Checkout for a subscription while the account already has a paid plan:
 * a second subscription would bill the buyer twice. A 409 to the caller;
 * changing plans happens in the customer portal.
 */
export class AlreadySubscribedError extends Error {
  constructor() {
    super("[billing] this account already has a paid plan; plans change in the customer portal");
    this.name = "AlreadySubscribedError";
  }
}

/**
 * The webhook request is not a verifiable provider event: a missing or bad
 * signature, a stale timestamp, a payload without the envelope's fields.
 * The route answers 400 and logs a warning. Anything else thrown from a
 * webhook (provider API reads, mapping bugs) is a 500 logged as an error.
 * Providers retry both, so the split decides how loudly it is logged.
 */
export class WebhookVerificationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WebhookVerificationError";
  }
}

export interface BillingAdapter {
  createCheckout(input: CheckoutInput): Promise<{ url: string }>;
  openPortal(input: PortalInput): Promise<{ url: string }>;
  /** Every purchasable price that carries a kit lookup key — GET /billing/prices. */
  listPrices(): Promise<CatalogPrice[]>;
  /** Verify the signature and map the event; throws on invalid signature. */
  handleWebhook(rawBody: string | Uint8Array, headers: HeaderReader): Promise<WebhookResult>;
}

/** One account's share of a webhook event: its deltas folded into its doc. */
export interface EventWrite {
  uid: string;
  /** The doc after the event; null = nothing to write (every delta was stale). */
  mutate(current: EntitlementDoc | null): EntitlementDoc | null;
}

/** Persistence port — Firestore in this backend, Postgres on Supabase. */
export interface EntitlementStore {
  get(uid: string): Promise<EntitlementDoc | null>;
  /**
   * Apply one webhook event's writes and record its id as processed in one
   * atomic commit. Credit grants are relative, so the commit must also be
   * atomic against a concurrent /credits/consume, and a crash must never
   * leave a grant applied with its event unmarked, for the provider's retry
   * to apply it again. An event with no writes is still recorded. Returns
   * null when the event was already recorded (nothing written), else the
   * docs written.
   */
  applyEvent(eventId: string, writes: EventWrite[]): Promise<Array<{ uid: string; doc: EntitlementDoc }> | null>;
}

/** Auth-claims mirror port — forces clients to see `paid` without a doc read. */
export interface ClaimsWriter {
  setPaid(uid: string, paid: boolean): Promise<void>;
}
