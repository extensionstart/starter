/**
 * The billing contract every payment provider's adapter implements, and the
 * entitlement doc the webhooks write. Entitlements change only in the
 * webhook path, never on a client's request.
 *
 * Dependency-free, so the Firebase deploy can pack it standalone and the
 * Supabase function (Deno) can load a copy of it.
 */

// The `mirror:core-billing:*` blocks are hand-copies of
// packages/core-billing/src/types.ts, the source of truth (this package
// cannot import workspace TS). test/type-parity.test.ts fails when the code
// inside a pair of blocks drifts; comments may differ. Backend-only fields
// sit outside the blocks.

/** The entitlement record, customers/{uid}. Only webhooks write it. */
export interface EntitlementDoc {
  // mirror:core-billing:start entitlement-fields
  /** The entitlement key, mirrored into the auth claims as `paid`. */
  paid: boolean;
  /** Lookup key of the active plan, null when free. */
  plan: string | null;
  status: EntitlementStatus | null;
  /** Epoch ms; null for lifetime or free. */
  currentPeriodEnd: number | null;
  /** Canceled but still paid until the period ends. */
  cancelAtPeriodEnd: boolean;
  /**
   * The spendable credit balance (monthly allowance plus packs), lowered only
   * by POST /credits/consume. null: the account never held credits, which a
   * consume counts as 0.
   */
  creditsRemaining: number | null;
  /**
   * The metered plan's monthly credits (the meter's denominator), reset by
   * each paid period's webhook. null: no metered plan.
   */
  creditsAllowance: number | null;
  /** Trial-once: set for good when the first trial starts. */
  trialUsed: boolean;
  /** Epoch ms of the event that produced this state. */
  updatedAt: number;
  // mirror:core-billing:end entitlement-fields

  /** The provider's customer id (Stripe cus_…), set by the first purchase. Never sent to the client. */
  customerId: string | null;
  /**
   * Every subscription and Lifetime payment, by the provider's id. `status`
   * and the plan fields around it show the best of them (applyDelta). Empty
   * in a doc from before this field, until its next event.
   */
  purchases: Record<string, Purchase>;
  /**
   * The pack part of creditsRemaining; the rest is allowance. Consume spends
   * allowance first, and the monthly reset replaces only the allowance, so
   * packs roll over. Never sent to the client.
   */
  packCreditsRemaining: number;
}

/** One subscription or Lifetime payment, as its own events left it. */
export interface Purchase {
  status: EntitlementStatus;
  plan: string | null;
  currentPeriodEnd: number | null;
  cancelAtPeriodEnd: boolean;
  /** Epoch ms of its newest event: an older one is stale. */
  updatedAt: number;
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
  purchases: {},
  packCreditsRemaining: 0,
};

/** A stored doc over the defaults, so a doc written before a field existed still reads complete. */
export function hydrateDoc(data: unknown): EntitlementDoc {
  return { ...DEFAULT_ENTITLEMENTS, ...(data as Partial<EntitlementDoc> | undefined) };
}

/**
 * A credit change carried by a webhook. Unlike a purchase's state, it is
 * relative (or scoped to a billing period) and always applies: skipping it as
 * stale would lose purchased credits. Event-id dedupe keeps a replay from
 * applying it twice.
 */
export interface CreditsOp {
  /** Pack credits to add (they roll over). Negative on a refund; the balance stops at 0. */
  grant?: number;
  /**
   * Resets the allowance: creditsRemaining becomes packCreditsRemaining +
   * amount, so unused allowance does not roll over. null clears the
   * allowance (the last subscription ended) and keeps the packs.
   */
  setAllowance?: number | null;
}

/** A state change for one account, mapped from a webhook event. */
export interface EntitlementDelta {
  uid: string;
  /** When the provider event happened (epoch ms), for the stale-event guard. */
  occurredAt: number;
  /** The subscription or Lifetime payment the event is about, as it stands now. */
  purchase?: Omit<Purchase, "updatedAt"> & { id: string };
  /** The provider's customer, when the event names one. */
  customerId?: string;
  /** The event is about a trial. */
  trialUsed?: true;
  credits?: CreditsOp;
}

export interface WebhookResult {
  eventId: string;
  /** Empty for an event the adapter does not act on (the provider still gets a 200). */
  deltas: EntitlementDelta[];
}

/** One purchasable price, as GET /billing/prices returns it and the plan picker renders it. */
export interface CatalogPrice {
  // mirror:core-billing:start catalog-price
  /** The price's lookup_key, or the metadata field that holds it where the provider has none. */
  lookupKey: string;
  /** In the currency's smallest unit: 499 is $4.99. */
  amount: number;
  /** ISO 4217, lowercase. */
  currency: string;
  /** null for a one-time price. */
  interval: "day" | "week" | "month" | "year" | null;
  /** Intervals per billing period (1 is every month). */
  intervalCount: number;
  /** A credit pack's size, from the `credits` metadata. */
  credits: number | null;
  /** A metered plan's monthly allowance, from the `monthly_credits` metadata. */
  monthlyCredits: number | null;
  // mirror:core-billing:end catalog-price
}

export interface CheckoutInput {
  uid: string;
  email?: string;
  /** The buyer's address, for a provider that guesses the country from it. */
  ip?: string;
  /** Resolved to a price on the server. A client never sends a price id. */
  lookupKey: string;
  /** The provider customer to reuse, when one is recorded. */
  customerId?: string;
  /** Trial-once, decided on the server: false withholds the configured trial. */
  trialEligible?: boolean;
  /**
   * The account already holds a paid plan (trialing, active, past_due or
   * lifetime), decided on the server. A recurring price then throws
   * AlreadySubscribedError; a one-time one (a credit pack, Lifetime) does not.
   */
  hasPaidPlan?: boolean;
}

export interface PortalInput {
  uid: string;
  /** The recorded provider customer. Stripe needs it; a provider that finds the customer by uid does not. */
  customerId: string | null;
}

/** Case-insensitive header lookup. Each provider signs its webhooks in headers of its own. */
export type HeaderReader = (name: string) => string | undefined;

/** The portal was asked for before any purchase recorded a provider customer (a 409). */
export class NoBillingAccountError extends Error {
  constructor() {
    super("[billing] no billing account yet for this user");
    this.name = "NoBillingAccountError";
  }
}

/** Nothing purchasable carries the lookup key (a 409, not a 500: the fix is in the provider, not the code). */
export class PriceUnavailableError extends Error {
  constructor(lookupKey: string, noun: "price" | "product" = "price") {
    super(
      `[billing] no ${noun} with lookup_key "${lookupKey}" is purchasable (missing, or archived): ` +
        "run the provider's seed script, or unarchive it in the dashboard",
    );
    this.name = "PriceUnavailableError";
  }
}

/** A subscription checkout for an account that already has a paid plan (a 409). Plans change in the customer portal. */
export class AlreadySubscribedError extends Error {
  constructor() {
    super("[billing] this account already has a paid plan; plans change in the customer portal");
    this.name = "AlreadySubscribedError";
  }
}

/**
 * The webhook request is not a verifiable provider event: a missing or bad
 * signature, a stale timestamp, or a payload without the envelope's fields.
 * The route answers 400 and logs a warning; anything else a webhook throws is
 * a 500 logged as an error. Providers retry both.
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
  /** Every purchasable price that carries a lookup key. */
  listPrices(): Promise<CatalogPrice[]>;
  /** Verifies the signature (WebhookVerificationError when it fails) and maps the event. */
  handleWebhook(rawBody: string | Uint8Array, headers: HeaderReader): Promise<WebhookResult>;
}

/** One account's share of a webhook event. */
export interface EventWrite {
  uid: string;
  /** The doc after the event, or null when there is nothing to write (every delta was stale). */
  mutate(current: EntitlementDoc | null): EntitlementDoc | null;
}

/** The entitlement store port. Each stack's database implements it. */
export interface EntitlementStore {
  get(uid: string): Promise<EntitlementDoc | null>;
  /**
   * Applies one webhook event's writes and records its id as processed, in
   * one atomic commit that is also atomic against a concurrent
   * /credits/consume. Credit grants are relative, so a crash must never leave
   * one applied with its event unrecorded, or the provider's retry would
   * grant it again. An event with no writes is still recorded. Returns null
   * when the event was already recorded (nothing written), else the docs written.
   */
  applyEvent(eventId: string, writes: EventWrite[]): Promise<Array<{ uid: string; doc: EntitlementDoc }> | null>;
}

/** Mirrors `paid` into the account's auth claims, so a gated check reads the token instead of the database. */
export interface ClaimsWriter {
  setPaid(uid: string, paid: boolean): Promise<void>;
}
