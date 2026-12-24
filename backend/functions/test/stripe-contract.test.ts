/**
 * The Stripe adapter through the shared BillingAdapter contract. The binding
 * encodes the contract's events as Stripe payloads. The fake gateway only
 * compares the signature string, since the SDK owns the crypto
 * (stripe-gateway.test.ts checks the real one).
 */
import { createStripeAdapter, type StripeEvent, type StripeGateway } from "../src/billing/stripe-adapter.js";
import { runBillingAdapterContract, type CanonicalEvent } from "./adapter-contract.js";

const VALID_SIGNATURE = "t=1,v1=valid";

function encodeStripe(event: CanonicalEvent): StripeEvent {
  const at = Math.floor(event.at / 1000);
  switch (event.kind) {
    case "checkoutSubscription":
      return {
        id: event.eventId,
        type: "checkout.session.completed",
        created: at,
        data: {
          object: {
            mode: "subscription",
            customer: event.customerId,
            metadata: { uid: event.uid, lookupKey: "premium_monthly" },
          },
        },
      };
    case "checkoutLifetime":
      return {
        id: event.eventId,
        type: "checkout.session.completed",
        created: at,
        data: {
          object: {
            mode: "payment",
            payment_status: "paid",
            payment_intent: `pi_${event.paymentId ?? "1"}`,
            // Set because checkout asks for customer_creation "always"; a
            // payment session without it completes with customer: null.
            customer: event.customerId,
            metadata: { uid: event.uid, lookupKey: event.plan },
          },
        },
      };
    case "subscriptionStatus":
      return {
        id: event.eventId,
        type: "customer.subscription.updated",
        created: at,
        data: {
          object: {
            id: event.subscriptionId ?? "sub_1",
            status: event.status,
            customer: event.customerId,
            cancel_at_period_end: event.cancelAtPeriodEnd ?? false,
            ...(event.periodEnd !== undefined ? { current_period_end: Math.floor(event.periodEnd / 1000) } : {}),
            metadata: { uid: event.uid },
            items: { data: [{ price: { lookup_key: event.plan } }] },
          },
        },
      };
    case "meteredFirstPeriod":
      return {
        id: event.eventId,
        type: "invoice.paid",
        created: at,
        data: {
          object: {
            billing_reason: "subscription_create",
            customer: event.customerId,
            parent: {
              subscription_details: {
                metadata: {
                  uid: event.uid,
                  lookupKey: "premium_metered_monthly",
                  monthly_credits: String(event.monthlyCredits),
                },
              },
            },
          },
        },
      };
    case "subscriptionDeleted":
      return {
        id: event.eventId,
        type: "customer.subscription.deleted",
        created: at,
        data: {
          object: {
            id: event.subscriptionId ?? "sub_1",
            status: "canceled",
            customer: "c1",
            metadata: { uid: event.uid },
          },
        },
      };
    case "foreignPurchase":
      return {
        id: event.eventId,
        type: "checkout.session.completed",
        created: at,
        data: {
          // A Payment Link: its address takes any ?client_reference_id=.
          object: {
            mode: "payment",
            payment_status: "paid",
            payment_intent: "pi_link",
            client_reference_id: event.uid,
            customer: null,
            metadata: {},
          },
        },
      };
    case "refund":
    case "partialRefund":
      return {
        id: event.eventId,
        type: "charge.refunded",
        created: at,
        data: {
          // An empty uid is a charge the kit did not create (the contract's
          // "unknown event" case): no metadata, so no deltas.
          // `refunded` is true once the whole amount is refunded.
          object: {
            refunded: event.kind === "refund",
            payment_intent: `pi_${(event.kind === "refund" ? event.paymentId : undefined) ?? "1"}`,
            metadata: event.uid ? { uid: event.uid } : {},
          },
        },
      };
  }
}

const PRICE_TYPES = new Map<string, "recurring" | "one_time">([
  ["premium_monthly", "recurring"],
  ["credits_500", "one_time"],
]);

const contractGateway: StripeGateway = {
  async findPriceByLookupKey(key) {
    const type = PRICE_TYPES.get(key);
    return type === undefined ? null : { id: `price_${key}`, type };
  },
  listPrices: async () => [],
  createCheckoutSession: async () => ({ url: "https://checkout.stripe.test/s" }),
  createPortalSession: async () => ({ url: "unused" }),
  async verifyWebhook(rawBody, signature) {
    if (signature !== VALID_SIGNATURE) throw new Error("signature verification failed");
    return JSON.parse(typeof rawBody === "string" ? rawBody : new TextDecoder().decode(rawBody)) as StripeEvent;
  },
};

runBillingAdapterContract("stripe", () => ({
  adapter: createStripeAdapter(contractGateway, {
    successUrl: "https://x.test/s",
    cancelUrl: "https://x.test/c",
    portalReturnUrl: "https://x.test/a",
    trialDays: 0,
    automaticTax: false,
    allowPromotionCodes: true,
  }),
  encode: (event) => ({
    rawBody: JSON.stringify(encodeStripe(event)),
    headers: { "stripe-signature": VALID_SIGNATURE },
  }),
}));
