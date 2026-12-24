/**
 * The Stripe gateway with the real SDK and no network: against a fetch that
 * answers like api.stripe.com, so the SDK's own behavior (list pagination,
 * the request it writes) is what runs, and against webhooks the SDK signs
 * itself.
 */
import Stripe from "stripe";
import { describe, expect, it } from "vitest";
import { createStripeGateway } from "../src/billing/stripe-gateway.js";
import { WebhookVerificationError } from "../src/billing/types.js";

function price(id: string, lookupKey: string) {
  return {
    id,
    object: "price",
    active: true,
    currency: "usd",
    lookup_key: lookupKey,
    unit_amount: 499,
    recurring: null,
    type: "one_time",
    metadata: {},
    product: { id: "prod_1", object: "product", active: true },
  };
}

describe("createStripeGateway", () => {
  it("listPrices reads every page, not just the first 100 prices", async () => {
    const requested: string[] = [];
    const fakeFetch = (url: string | URL | Request): Promise<Response> => {
      const href = String(url);
      requested.push(href);
      const firstPage = new URL(href).searchParams.get("starting_after") === null;
      return Promise.resolve(
        Response.json({
          object: "list",
          url: "/v1/prices",
          has_more: firstPage,
          data: [firstPage ? price("price_1", "premium_monthly") : price("price_2", "credits_pack_small")],
        }),
      );
    };
    const gateway = createStripeGateway("sk_test_fake", "whsec_fake", fakeFetch as typeof fetch);
    const rows = await gateway.listPrices();
    expect(rows.map((row) => row.lookupKey)).toEqual(["premium_monthly", "credits_pack_small"]);
    expect(requested).toHaveLength(2);
    expect(requested[1]).toContain("starting_after=price_1");
  });

  it("findPriceByLookupKey finds nothing to sell once the product is archived", async () => {
    const row = price("price_1", "premium_monthly");
    const gateway = createStripeGateway("sk_test_fake", "whsec_fake", (() =>
      Promise.resolve(Response.json({ data: [row] }))) as typeof fetch);
    await expect(gateway.findPriceByLookupKey("premium_monthly")).resolves.toMatchObject({ id: "price_1" });
    row.product.active = false;
    await expect(gateway.findPriceByLookupKey("premium_monthly")).resolves.toBeNull();
  });

  it("createCheckoutSession sends the uid, the trial and the known customer as Stripe reads them", async () => {
    let sent: Record<string, string> = {};
    const gateway = createStripeGateway("sk_test_fake", "whsec_fake", ((_url: string, init: RequestInit) => {
      sent = Object.fromEntries(new URLSearchParams(init.body as string));
      return Promise.resolve(Response.json({ url: "https://checkout.stripe.test" }));
    }) as typeof fetch);
    const session = {
      priceId: "price_1",
      successUrl: "https://s.test",
      cancelUrl: "https://c.test",
      allowPromotionCodes: true,
      metadata: { uid: "u1" },
    };
    const common = {
      "line_items[0][price]": "price_1",
      "line_items[0][quantity]": "1",
      success_url: "https://s.test",
      cancel_url: "https://c.test",
      allow_promotion_codes: "true",
      "metadata[uid]": "u1",
    };

    await gateway.createCheckoutSession({
      ...session,
      mode: "subscription",
      automaticTax: false,
      customerEmail: "a@example.com",
      paymentMethodCollection: "if_required",
      subscription: { metadata: { uid: "u1" }, trialDays: 7 },
    });
    expect(sent).toEqual({
      ...common,
      mode: "subscription",
      "automatic_tax[enabled]": "false",
      customer_email: "a@example.com",
      payment_method_collection: "if_required",
      "subscription_data[metadata][uid]": "u1",
      "subscription_data[trial_period_days]": "7",
      "subscription_data[trial_settings][end_behavior][missing_payment_method]": "cancel",
    });

    await gateway.createCheckoutSession({
      ...session,
      mode: "payment",
      automaticTax: true,
      customerId: "cus_1",
      paymentIntentMetadata: { uid: "u1" },
    });
    expect(sent).toEqual({
      ...common,
      mode: "payment",
      "automatic_tax[enabled]": "true",
      customer: "cus_1",
      "customer_update[address]": "auto",
      "payment_intent_data[metadata][uid]": "u1",
    });
  });

  it("verifyWebhook accepts a correctly signed event, as text or bytes, and nothing else", async () => {
    const secret = "whsec_test_secret";
    const gateway = createStripeGateway("sk_test_fake", secret);
    const payload = JSON.stringify({ id: "evt_1", object: "event", type: "checkout.session.completed", data: {} });
    const sign = (body: string, key = secret) =>
      Stripe.webhooks.generateTestHeaderString({ payload: body, secret: key });

    await expect(gateway.verifyWebhook(payload, sign(payload))).resolves.toMatchObject({ id: "evt_1" });
    await expect(gateway.verifyWebhook(new TextEncoder().encode(payload), sign(payload))).resolves.toMatchObject({
      id: "evt_1",
    });
    for (const [body, signature] of [
      [payload.replace("evt_1", "evt_2"), sign(payload)],
      [payload, sign(payload, "whsec_someone_else")],
      [payload, ""],
    ] as const) {
      await expect(gateway.verifyWebhook(body, signature)).rejects.toBeInstanceOf(WebhookVerificationError);
    }
  });
});
