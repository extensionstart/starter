/**
 * The StripeGateway on the Stripe SDK, the only file that imports it. It
 * only translates calls; every decision lives in the adapter. The SDK uses
 * fetch and Web Crypto here, so the same file runs on Node and on Deno.
 */
import Stripe from "stripe";
import type { CatalogPriceInput } from "./catalog.js";
import type { StripeCheckoutParams, StripeEvent, StripeGateway } from "./stripe-adapter.js";
import { WebhookVerificationError } from "./types.js";

/**
 * A price is purchasable only while its product is active too: Stripe keeps
 * the price of an archived product active and refuses it only at checkout.
 * The list calls expand the product so this can check it.
 */
function productIsActive(product: string | Stripe.Product | Stripe.DeletedProduct): boolean {
  if (typeof product === "string") return true; // not expanded: nothing to check
  if ("deleted" in product && product.deleted === true) return false;
  return (product as Stripe.Product).active;
}

/** `fetchImpl` points the SDK at a fake API in tests; production uses the global fetch. */
export function createStripeGateway(secretKey: string, webhookSecret: string, fetchImpl?: typeof fetch): StripeGateway {
  const stripe = new Stripe(secretKey, { timeout: 10_000, httpClient: Stripe.createFetchHttpClient(fetchImpl) });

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
      // The metadata carries the credit amounts (`credits`, `monthly_credits`).
      // You set them in Stripe, so no client can influence them.
      return {
        id: price.id,
        type: price.type === "recurring" ? "recurring" : "one_time",
        metadata: price.metadata,
      };
    },

    async listPrices() {
      const rows: CatalogPriceInput[] = [];
      // Iterates every page: one page stops at 100 prices and would hide the rest.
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
        success_url: params.successUrl,
        cancel_url: params.cancelUrl,
        allow_promotion_codes: params.allowPromotionCodes,
        automatic_tax: { enabled: params.automaticTax },
        metadata: params.metadata,
        ...(params.customerId !== undefined ? { customer: params.customerId } : {}),
        // Stripe refuses to tax a known customer without an address, unless checkout may save the one it asks for.
        ...(params.customerId !== undefined && params.automaticTax
          ? { customer_update: { address: "auto" as const } }
          : {}),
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
      if (session.url === null) throw new Error("[stripe] the checkout session came back without a url");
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
        // A UTF-8 JSON body decodes losslessly, so the signature still matches.
        const payload = typeof rawBody === "string" ? rawBody : new TextDecoder().decode(rawBody);
        const event = await stripe.webhooks.constructEventAsync(payload, signature, webhookSecret);
        return event as unknown as StripeEvent;
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        throw new WebhookVerificationError(
          `[stripe] webhook signature verification failed (is STRIPE_WEBHOOK_SECRET this endpoint's signing secret?): ${reason}`,
        );
      }
    },
  };
}
