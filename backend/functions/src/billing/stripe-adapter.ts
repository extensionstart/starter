/**
 * Stripe adapter: subscriptions, Lifetime and credit packs, card-free
 * trials, promo codes, the automatic Tax flag. All prices are resolved by
 * lookup_key — raw price ids never appear in client input or env.
 *
 * uid propagation (no customer→uid index needed):
 * - checkout session:  client_reference_id + metadata.uid
 * - subscriptions:     subscription_data.metadata.uid → present on every
 *                      customer.subscription.* event
 * - one-time payments: payment_intent_data.metadata.uid → present on the
 *                      charge, so charge.refunded can revoke lifetime access
 *
 * The StripeGateway port is the thin SDK edge (see stripe-gateway.ts); this
 * module holds every mapping decision and stays unit-testable without Stripe.
 */
import { parseCredits, toCatalog, type CatalogPriceInput } from "./catalog.js";
import {
  periodDeltas,
  purchaseDelta,
  refundDelta,
  subscriptionDelta,
  subscriptionEndedDelta,
  subscriptionStatus,
} from "./entitlements.js";
import {
  AlreadySubscribedError,
  NoBillingAccountError,
  PriceUnavailableError,
  type BillingAdapter,
  type CheckoutInput,
  type EntitlementDelta,
  WebhookVerificationError,
} from "./types.js";

export interface StripeCheckoutParams {
  mode: "subscription" | "payment";
  priceId: string;
  clientReferenceId: string;
  successUrl: string;
  cancelUrl: string;
  allowPromotionCodes: boolean;
  automaticTax: boolean;
  metadata: Record<string, string>;
  customerId?: string;
  customerEmail?: string;
  /** Payment mode only, and never with customerId: make the session create a Customer. */
  customerCreation?: "always";
  subscription?: {
    metadata: Record<string, string>;
    trialDays?: number;
  };
  paymentIntentMetadata?: Record<string, string>;
  /** Card-free trials: collect a payment method only when one is required. */
  paymentMethodCollection?: "always" | "if_required";
}

/** The SDK surface the adapter needs — implemented in stripe-gateway.ts. */
export interface StripeGateway {
  /**
   * The active price carrying this lookup key — null when there is none, or
   * when its product is archived or deleted (Stripe keeps such a price
   * active and refuses only at checkout).
   */
  findPriceByLookupKey(
    lookupKey: string,
  ): Promise<{ id: string; type: "recurring" | "one_time"; metadata?: Record<string, string> } | null>;
  /** Every active price with a lookup key on an active product. */
  listPrices(): Promise<CatalogPriceInput[]>;
  createCheckoutSession(params: StripeCheckoutParams): Promise<{ url: string }>;
  createPortalSession(customerId: string, returnUrl: string): Promise<{ url: string }>;
  /** Signature verification (constructEventAsync); throws when invalid. */
  verifyWebhook(rawBody: string | Uint8Array, signature: string): Promise<StripeEvent>;
}

export interface StripeBillingConfig {
  successUrl: string;
  cancelUrl: string;
  portalReturnUrl: string;
  /** 0 = no trial. Trials are card-free (missing payment method → cancel). */
  trialDays: number;
  automaticTax: boolean;
  allowPromotionCodes: boolean;
}

// Minimal event shapes — narrowed at runtime; the SDK's types stay behind the gateway.
export interface StripeEvent {
  id: string;
  type: string;
  /** Epoch seconds. */
  created: number;
  data: { object: Record<string, unknown> };
}

interface SubscriptionObject {
  id: string;
  status: string;
  customer: string;
  cancel_at_period_end?: boolean;
  /** API versions before 2025-03-31; later ones carry it on the items. */
  current_period_end?: number;
  metadata?: Record<string, string>;
  items?: { data?: Array<{ current_period_end?: number; price?: { lookup_key?: string | null } }> };
}

export function createStripeAdapter(gateway: StripeGateway, config: StripeBillingConfig): BillingAdapter {
  return {
    async createCheckout(input: CheckoutInput) {
      const price = await gateway.findPriceByLookupKey(input.lookupKey);
      if (!price) throw new PriceUnavailableError(input.lookupKey);
      if (price.type === "recurring" && input.hasPaidPlan === true) throw new AlreadySubscribedError();

      // Credit amounts live in Stripe PRICE metadata (`credits` on
      // packs, `monthly_credits` on metered plans) — copied server-side into
      // session/subscription metadata here, so the webhook can grant without
      // an API call and the client never supplies an amount.
      const metadata: Record<string, string> = { uid: input.uid, lookupKey: input.lookupKey };
      const packCredits = price.metadata?.["credits"];
      const monthlyCredits = price.metadata?.["monthly_credits"];
      const params: StripeCheckoutParams = {
        mode: price.type === "recurring" ? "subscription" : "payment",
        priceId: price.id,
        clientReferenceId: input.uid,
        successUrl: config.successUrl,
        cancelUrl: config.cancelUrl,
        allowPromotionCodes: config.allowPromotionCodes,
        automaticTax: config.automaticTax,
        metadata,
        ...(input.customerId !== undefined
          ? { customerId: input.customerId }
          : input.email !== undefined
            ? { customerEmail: input.email }
            : {}),
      };
      if (price.type === "recurring") {
        // Trial-once is server-enforced: the route passes trialEligible from
        // the entitlement doc — a reinstall can't reset it.
        const withTrial = config.trialDays > 0 && input.trialEligible !== false;
        params.subscription = {
          // monthly_credits rides on the subscription so every later
          // invoice.paid carries it (subscription_details.metadata).
          metadata: { ...metadata, ...(monthlyCredits !== undefined ? { monthly_credits: monthlyCredits } : {}) },
          ...(withTrial ? { trialDays: config.trialDays } : {}),
        };
        if (withTrial) params.paymentMethodCollection = "if_required";
      } else {
        // A payment-mode session creates a Customer only when told to, and
        // the portal needs one: a first-time Lifetime or pack buyer would
        // otherwise have no customer id stored and get "no billing account"
        // from Manage billing. (Subscription sessions always create one.)
        if (input.customerId === undefined) params.customerCreation = "always";
        // credits rides on the session AND the payment intent: the session
        // metadata drives the grant, the intent metadata drives the
        // charge.refunded revoke.
        if (packCredits !== undefined) params.metadata["credits"] = packCredits;
        params.paymentIntentMetadata = { ...metadata, ...(packCredits !== undefined ? { credits: packCredits } : {}) };
      }
      return gateway.createCheckoutSession(params);
    },

    listPrices: async () => toCatalog(await gateway.listPrices()),

    async openPortal(input) {
      if (input.customerId === null) throw new NoBillingAccountError();
      return gateway.createPortalSession(input.customerId, config.portalReturnUrl);
    },

    async handleWebhook(rawBody, headers) {
      const signature = headers("stripe-signature");
      // The caller's fault, like a bad signature: the route answers 400, not 500.
      if (signature === undefined) throw new WebhookVerificationError("[billing] missing stripe-signature header");
      const event = await gateway.verifyWebhook(rawBody, signature);
      return { eventId: event.id, deltas: mapEvent(event) };
    },
  };
}

/** basil (2025-03) moved invoice.subscription_details under invoice.parent —
 * support both shapes; the test-clock suite pins the live one. */
function invoiceSubscriptionMetadata(object: Record<string, unknown>): Record<string, string> {
  const direct = object["subscription_details"] as { metadata?: Record<string, string> } | undefined;
  const parent = object["parent"] as { subscription_details?: { metadata?: Record<string, string> } } | undefined;
  return direct?.metadata ?? parent?.subscription_details?.metadata ?? {};
}

/** The webhook event table — one place, exhaustively tested. */
export function mapEvent(event: StripeEvent): EntitlementDelta[] {
  const occurredAt = event.created * 1000;
  const object = event.data.object;

  switch (event.type) {
    // A delayed payment method (ACH or SEPA debit, Boleto, a bank transfer)
    // completes the session before the money arrives: payment_status is
    // "unpaid" and the one-time purchase is granted on
    // async_payment_succeeded instead. A failed one was never granted, so
    // it has nothing to revoke.
    case "checkout.session.completed":
    case "checkout.session.async_payment_succeeded": {
      const uid = typeof object["client_reference_id"] === "string" ? object["client_reference_id"] : null;
      if (uid === null) return [];
      const customerId = typeof object["customer"] === "string" ? object["customer"] : null;
      // Subscription mode: state comes from customer.subscription.* — only
      // record the customer link here (portal needs it).
      if (object["mode"] !== "payment") return periodDeltas(uid, occurredAt, customerId, null);
      if (object["payment_status"] === "unpaid") return [];
      const metadata = (object["metadata"] ?? {}) as Record<string, string>;
      return [
        purchaseDelta(uid, occurredAt, {
          customerId,
          lookupKey: metadata["lookupKey"] ?? null,
          credits: parseCredits(metadata["credits"]),
        }),
      ];
    }

    case "invoice.paid": {
      // Each paid invoice of a METERED subscription opens a period. Invoices
      // of plans without monthly_credits change nothing.
      const metadata = invoiceSubscriptionMetadata(object);
      const uid = metadata["uid"];
      if (uid === undefined) return [];
      return periodDeltas(uid, occurredAt, null, parseCredits(metadata["monthly_credits"]));
    }

    case "customer.subscription.created":
    case "customer.subscription.updated": {
      const sub = object as unknown as SubscriptionObject;
      const uid = sub.metadata?.["uid"];
      const status = subscriptionStatus(sub.status);
      if (uid === undefined || status === undefined) return [];
      const item = sub.items?.data?.[0];
      // Webhooks render in the account's API version; from 2025-03-31 on the
      // billing period (a trial's end, the next renewal) lives on the item.
      const periodEnd = sub.current_period_end ?? item?.current_period_end;
      return [
        subscriptionDelta(uid, occurredAt, {
          status,
          plan: item?.price?.lookup_key ?? null,
          currentPeriodEnd: periodEnd !== undefined ? periodEnd * 1000 : null,
          cancelAtPeriodEnd: sub.cancel_at_period_end ?? false,
          customerId: sub.customer,
        }),
      ];
    }

    case "customer.subscription.deleted": {
      const uid = (object as unknown as SubscriptionObject).metadata?.["uid"];
      return uid === undefined ? [] : [subscriptionEndedDelta(uid, occurredAt)];
    }

    case "charge.refunded": {
      // Metadata came from payment_intent_data.metadata (set at checkout).
      // `refunded` turns true only once the whole charge is refunded.
      const metadata = (object["metadata"] ?? {}) as Record<string, string>;
      const uid = metadata["uid"];
      if (uid === undefined || object["refunded"] !== true) return [];
      return [refundDelta(uid, occurredAt, parseCredits(metadata["credits"]))];
    }

    default:
      return [];
  }
}
