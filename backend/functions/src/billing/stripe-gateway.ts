/**
 * The real StripeGateway — the only file that imports the Stripe SDK.
 * Kept to mechanical translation (no mapping decisions live here) so the
 * adapter's logic stays testable without Stripe. Runtime-neutral: the SDK
 * speaks fetch and verifies signatures with Web Crypto, so the same file
 * runs on Cloud Functions (Node) and Supabase Edge (Deno).
 */
import Stripe from "stripe";
import type { CatalogPriceInput } from "./catalog.js";
import type { StripeCheckoutParams, StripeEvent, StripeGateway } from "./stripe-adapter.js";
import { WebhookVerificationError } from "./types.js";

/**
 * Purchasable means the price is active AND its product is: Stripe keeps a
 * price active when its product is archived and refuses only at checkout
 * ("its product is not active"). `expand: ["data.product"]` makes the
 * product visible here.
 */
function productIsActive(product: string | Stripe.Product | Stripe.DeletedProduct): boolean {
  if (typeof product === "string") return true; // not expanded — nothing known against it
  if ("deleted" in product && product.deleted === true) return false;
  return (product as Stripe.Product).active;
}

/** `fetchImpl` points the SDK at a fake API in tests; production uses the global fetch. */
export function createStripeGateway(secretKey: string, webhookSecret: string, fetchImpl?: typeof fetch): StripeGateway {
  const stripe = new Stripe(secretKey, { httpClient: Stripe.createFetchHttpClient(fetchImpl) });

  return {
    async findPriceByLookupKey(lookupKey) {
      const prices = await stripe.prices.list({
        lookup_keys: [lookupKey],
        limit: 1,
        active: true,
        expand: ["data.product"],
      });
      const price = prices.data[0];
      if (!price || !productIsActive(price.product)) return null;
      // metadata carries credit amounts: `credits` on packs,
      // `monthly_credits` on metered plans — seller-set in Stripe, so it's
      // server-side data the client can never influence.
      return { id: price.id, type: price.type, metadata: price.metadata };
    },

    async listPrices() {
      const rows: CatalogPriceInput[] = [];
      // Iterating the list pages through the whole catalog; one call alone
      // stops at 100 prices and would hide the rest.
      for await (const price of stripe.prices.list({ active: true, limit: 100, expand: ["data.product"] })) {
        if (typeof price.lookup_key !== "string" || price.unit_amount === null) continue;
        if (!productIsActive(price.product)) continue;
        rows.push({
          lookupKey: price.lookup_key,
          amount: price.unit_amount,
          currency: price.currency,
          interval: price.recurring?.interval ?? null,
          intervalCount: price.recurring?.interval_count ?? 1,
          metadata: price.metadata,
        });
      }
      return rows;
    },

    async createCheckoutSession(params: StripeCheckoutParams) {
      const session = await stripe.checkout.sessions.create({
        mode: params.mode,
        line_items: [{ price: params.priceId, quantity: 1 }],
        client_reference_id: params.clientReferenceId,
        success_url: params.successUrl,
        cancel_url: params.cancelUrl,
        allow_promotion_codes: params.allowPromotionCodes,
        automatic_tax: { enabled: params.automaticTax },
        metadata: params.metadata,
        ...(params.customerId !== undefined ? { customer: params.customerId } : {}),
        ...(params.customerEmail !== undefined ? { customer_email: params.customerEmail } : {}),
        ...(params.customerCreation !== undefined ? { customer_creation: params.customerCreation } : {}),
        ...(params.paymentMethodCollection !== undefined
          ? { payment_method_collection: params.paymentMethodCollection }
          : {}),
        ...(params.subscription !== undefined
          ? {
              subscription_data: {
                metadata: params.subscription.metadata,
                ...(params.subscription.trialDays !== undefined
                  ? {
                      trial_period_days: params.subscription.trialDays,
                      trial_settings: {
                        end_behavior: { missing_payment_method: "cancel" as const },
                      },
                    }
                  : {}),
              },
            }
          : {}),
        ...(params.paymentIntentMetadata !== undefined
          ? { payment_intent_data: { metadata: params.paymentIntentMetadata } }
          : {}),
      });
      if (session.url === null) throw new Error("[billing] checkout session has no url");
      return { url: session.url };
    },

    async createPortalSession(customerId, returnUrl) {
      const session = await stripe.billingPortal.sessions.create({
        customer: customerId,
        return_url: returnUrl,
      });
      return { url: session.url };
    },

    async verifyWebhook(rawBody, signature) {
      try {
        // Bytes decode losslessly for a UTF-8 JSON body; constructEventAsync
        // checks the signature with Web Crypto on both runtimes.
        const payload = typeof rawBody === "string" ? rawBody : new TextDecoder().decode(rawBody);
        const event = await stripe.webhooks.constructEventAsync(payload, signature, webhookSecret);
        return event as unknown as StripeEvent;
      } catch (error) {
        throw new WebhookVerificationError(
          error instanceof Error ? error.message : "[stripe] webhook verification failed",
        );
      }
    },
  };
}
