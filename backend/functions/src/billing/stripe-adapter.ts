/**
 * The Stripe adapter: subscriptions, Lifetime and credit packs, card-free
 * trials, promo codes and Stripe Tax. Prices resolve by lookup_key, so a
 * price id never appears in client input or env.
 *
 * Every event finds its account without a customer-to-uid index: the server
 * writes the uid into the metadata of the checkout session, of the
 * subscription (on every customer.subscription.* event), and of a one-time
 * payment's intent (so charge.refunded can revoke Lifetime).
 *
 * The SDK stays behind the StripeGateway port (stripe-gateway.ts), so every
 * mapping decision here is testable without Stripe.
 */
import { parseCredits, toCatalog, type CatalogPriceInput } from "./catalog.js";
import { periodDeltas, purchaseDelta, refundDelta, subscriptionDelta, subscriptionStatus } from "./entitlements.js";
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
  successUrl: string;
  cancelUrl: string;
  allowPromotionCodes: boolean;
  automaticTax: boolean;
  metadata: Record<string, string>;
  customerId?: string;
  customerEmail?: string;
  /** Payment mode only, and never with customerId: the session creates a Customer. */
  customerCreation?: "always";
  subscription?: {
    metadata: Record<string, string>;
    trialDays?: number;
  };
  paymentIntentMetadata?: Record<string, string>;
  /** Card-free trials: collect a payment method only when one is required. */
  paymentMethodCollection?: "always" | "if_required";
}

/** The SDK calls the adapter needs, implemented in stripe-gateway.ts. */
export interface StripeGateway {
  /**
   * The active price with this lookup key, or null when there is none or
   * its product is archived or deleted (Stripe keeps such a price active
   * and refuses it only at checkout).
   */
  findPriceByLookupKey(
    lookupKey: string,
  ): Promise<{ id: string; type: "recurring" | "one_time"; metadata?: Record<string, string> } | null>;
  /** Every active price with a lookup key on an active product. */
  listPrices(): Promise<CatalogPriceInput[]>;
  createCheckoutSession(params: StripeCheckoutParams): Promise<{ url: string }>;
  createPortalSession(customerId: string, returnUrl: string): Promise<{ url: string }>;
  /** Verifies the signature (constructEventAsync); WebhookVerificationError when it fails. */
  verifyWebhook(rawBody: string | Uint8Array, signature: string): Promise<StripeEvent>;
}

export interface StripeBillingConfig {
  successUrl: string;
  cancelUrl: string;
  portalReturnUrl: string;
  /** 0 is no trial. A trial asks for no card, and ends canceled when none was added. */
  trialDays: number;
  automaticTax: boolean;
  allowPromotionCodes: boolean;
}

// Minimal event shapes, narrowed at runtime. The SDK's types stay behind the gateway.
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
  /** When a planned cancellation takes effect, else null. */
  cancel_at?: number | null;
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

      // Credit amounts live in the price's metadata (`credits` on packs,
      // `monthly_credits` on metered plans). The server copies them into the
      // session or subscription, so the webhook grants without an API call
      // and a client never supplies an amount.
      const metadata: Record<string, string> = { uid: input.uid, lookupKey: input.lookupKey };
      const packCredits = price.metadata?.["credits"];
      const monthlyCredits = price.metadata?.["monthly_credits"];
      const params: StripeCheckoutParams = {
        mode: price.type === "recurring" ? "subscription" : "payment",
        priceId: price.id,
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
        // Trial-once: trialEligible comes from the entitlement doc, so a
        // reinstall cannot reset it.
        const withTrial = config.trialDays > 0 && input.trialEligible !== false;
        params.subscription = {
          // On the subscription, monthly_credits reaches every later invoice.paid.
          metadata: { ...metadata, ...(monthlyCredits !== undefined ? { monthly_credits: monthlyCredits } : {}) },
          ...(withTrial ? { trialDays: config.trialDays } : {}),
        };
        if (withTrial) params.paymentMethodCollection = "if_required";
      } else {
        // A payment-mode session creates a Customer only when asked, and the
        // portal needs one: without it a first Lifetime or pack buyer gets
        // "no billing account" from Manage billing.
        if (input.customerId === undefined) params.customerCreation = "always";
        // `credits` goes on the session for the grant and on the payment
        // intent for the charge.refunded revoke.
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
      // A missing signature is the caller's fault, like a bad one: a 400, not a 500.
      if (signature === undefined) throw new WebhookVerificationError("[billing] missing stripe-signature header");
      const event = await gateway.verifyWebhook(rawBody, signature);
      return { eventId: event.id, deltas: mapEvent(event) };
    },
  };
}

/** The 2025-03 (basil) API moved invoice.subscription_details under invoice.parent; both shapes are read. */
function invoiceSubscriptionMetadata(object: Record<string, unknown>): Record<string, string> {
  const direct = object["subscription_details"] as { metadata?: Record<string, string> } | undefined;
  const parent = object["parent"] as { subscription_details?: { metadata?: Record<string, string> } } | undefined;
  return direct?.metadata ?? parent?.subscription_details?.metadata ?? {};
}

/** Every Stripe event the backend acts on, and what it changes. */
export function mapEvent(event: StripeEvent): EntitlementDelta[] {
  const occurredAt = event.created * 1000;
  const object = event.data.object;

  switch (event.type) {
    // A delayed payment method (ACH or SEPA debit, Boleto, a bank transfer)
    // completes the session "unpaid", before the money arrives. The purchase
    // is granted on async_payment_succeeded instead, and a failed one was
    // never granted, so it has nothing to revoke.
    case "checkout.session.completed":
    case "checkout.session.async_payment_succeeded": {
      // Only the server can set metadata. A client_reference_id proves
      // nothing: the address of a Payment Link takes any.
      const metadata = (object["metadata"] ?? {}) as Record<string, string>;
      const uid = metadata["uid"];
      if (uid === undefined) return [];
      const customerId = typeof object["customer"] === "string" ? object["customer"] : null;
      // A subscription's state comes from customer.subscription.*; this
      // event only records the customer link the portal needs.
      if (object["mode"] !== "payment") return periodDeltas(uid, occurredAt, customerId, null);
      if (object["payment_status"] === "unpaid") return [];
      return [
        purchaseDelta(uid, occurredAt, {
          // The refund's charge names the payment intent. A session paid in
          // full by a promotion code has none, and nothing to refund.
          id: String(object["payment_intent"] ?? object["id"]),
          customerId,
          lookupKey: metadata["lookupKey"] ?? null,
          credits: parseCredits(metadata["credits"]),
        }),
      ];
    }

    case "invoice.paid": {
      // The first invoice of a metered subscription (a trial's zero-amount one
      // too) and every renewal open a period and reset its allowance. The
      // invoice of a plan change (subscription_update) opens none, and other
      // plans' invoices change nothing.
      if (!["subscription_create", "subscription_cycle"].includes(String(object["billing_reason"]))) return [];
      const metadata = invoiceSubscriptionMetadata(object);
      const uid = metadata["uid"];
      if (uid === undefined) return [];
      return periodDeltas(uid, occurredAt, null, parseCredits(metadata["monthly_credits"]));
    }

    case "customer.subscription.created":
    case "customer.subscription.updated":
    case "customer.subscription.deleted": {
      const sub = object as unknown as SubscriptionObject;
      const uid = sub.metadata?.["uid"];
      const status = event.type === "customer.subscription.deleted" ? "canceled" : subscriptionStatus(sub.status);
      if (uid === undefined || status === undefined) return [];
      const item = sub.items?.data?.[0];
      // The customer portal cancels a subscription by setting cancel_at, and
      // cancel_at_period_end stays false (in flexible billing mode, which
      // Checkout uses; the older classic mode sets the flag). Until then the
      // date is the period's end: a trial's end, or the next renewal.
      const cancelAt = sub.cancel_at ?? undefined;
      const periodEnd = cancelAt ?? sub.current_period_end ?? item?.current_period_end;
      return [
        subscriptionDelta(uid, occurredAt, {
          id: sub.id,
          status,
          plan: item?.price?.lookup_key ?? null,
          currentPeriodEnd: periodEnd !== undefined ? periodEnd * 1000 : null,
          cancelAtPeriodEnd: cancelAt !== undefined || sub.cancel_at_period_end === true,
          customerId: sub.customer,
        }),
      ];
    }

    case "charge.refunded": {
      // The metadata is the payment intent's, set at checkout. `refunded`
      // turns true only once the whole charge is refunded.
      const metadata = (object["metadata"] ?? {}) as Record<string, string>;
      const uid = metadata["uid"];
      if (uid === undefined || object["refunded"] !== true) return [];
      return [
        refundDelta(uid, occurredAt, {
          id: String(object["payment_intent"]),
          credits: parseCredits(metadata["credits"]),
        }),
      ];
    }

    default:
      return [];
  }
}
