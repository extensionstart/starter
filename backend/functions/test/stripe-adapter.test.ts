import { existsSync } from "node:fs";
import Stripe from "stripe";
import { describe, expect, it } from "vitest";
import {
  createStripeAdapter,
  mapEvent,
  type StripeBillingConfig,
  type StripeCheckoutParams,
  type StripeEvent,
  type StripeGateway,
} from "../src/billing/stripe-adapter.js";

const CONFIG: StripeBillingConfig = {
  successUrl: "https://x.test/thanks",
  cancelUrl: "https://x.test/pricing",
  portalReturnUrl: "https://x.test/account",
  trialDays: 0,
  automaticTax: false,
  allowPromotionCodes: true,
};

function fakeGateway(priceType: "recurring" | "one_time", metadata: Record<string, string> = {}) {
  const calls: { checkout: StripeCheckoutParams[]; portal: Array<[string, string]> } = {
    checkout: [],
    portal: [],
  };
  const gateway: StripeGateway = {
    findPriceByLookupKey: async (key) => ({ id: `price_${key}`, type: priceType, metadata }),
    listPrices: async () => [],
    createCheckoutSession: async (params) => {
      calls.checkout.push(params);
      return { url: "https://checkout.stripe.test/s" };
    },
    createPortalSession: async (customerId, returnUrl) => {
      calls.portal.push([customerId, returnUrl]);
      return { url: "https://portal.stripe.test/p" };
    },
    verifyWebhook: async () => {
      throw new Error("not used");
    },
  };
  return { gateway, calls };
}

describe("createCheckout", () => {
  it("recurring price → subscription mode with uid metadata on the subscription", async () => {
    const { gateway, calls } = fakeGateway("recurring");
    const adapter = createStripeAdapter(gateway, CONFIG);
    const { url } = await adapter.createCheckout({ uid: "u1", lookupKey: "premium_monthly" });
    expect(url).toContain("checkout.stripe.test");
    expect(calls.checkout[0]).toMatchObject({
      mode: "subscription",
      priceId: "price_premium_monthly",
      allowPromotionCodes: true,
      automaticTax: false,
      metadata: { uid: "u1", lookupKey: "premium_monthly" },
      subscription: { metadata: { uid: "u1", lookupKey: "premium_monthly" } },
    });
    expect(calls.checkout[0]?.paymentMethodCollection).toBeUndefined();
  });

  it("the configured trial runs card-free, and only for an account that never had one", async () => {
    const { gateway, calls } = fakeGateway("recurring");
    const adapter = createStripeAdapter(gateway, { ...CONFIG, trialDays: 7 });
    await adapter.createCheckout({ uid: "u1", lookupKey: "premium_monthly" });
    expect(calls.checkout[0]?.subscription?.trialDays).toBe(7);
    expect(calls.checkout[0]?.paymentMethodCollection).toBe("if_required");
    await adapter.createCheckout({ uid: "u1", lookupKey: "premium_monthly", trialEligible: false });
    expect(calls.checkout[1]?.subscription?.trialDays).toBeUndefined();
    expect(calls.checkout[1]?.paymentMethodCollection).toBeUndefined();
  });

  it("one-time price → payment mode with uid on the payment intent (refund revoke path)", async () => {
    const { gateway, calls } = fakeGateway("one_time");
    const adapter = createStripeAdapter(gateway, CONFIG);
    await adapter.createCheckout({ uid: "u1", lookupKey: "premium_lifetime" });
    expect(calls.checkout[0]).toMatchObject({
      mode: "payment",
      paymentIntentMetadata: { uid: "u1", lookupKey: "premium_lifetime" },
    });
    expect(calls.checkout[0]?.subscription).toBeUndefined();
  });

  it("reuses a known customer, and creates one only for a first one-time purchase (Stripe rejects it elsewhere)", async () => {
    // A one-time buyer needs a customer too, or the portal cannot open for them.
    const oneTime = fakeGateway("one_time");
    const lifetime = createStripeAdapter(oneTime.gateway, CONFIG);
    await lifetime.createCheckout({ uid: "u1", lookupKey: "premium_lifetime", email: "a@b.test" });
    expect(oneTime.calls.checkout[0]).toMatchObject({ customerCreation: "always", customerEmail: "a@b.test" });
    await lifetime.createCheckout({ uid: "u1", lookupKey: "premium_lifetime", email: "a@b.test", customerId: "cus_1" });
    expect(oneTime.calls.checkout[1]).toMatchObject({ customerId: "cus_1" });
    expect(oneTime.calls.checkout[1]?.customerEmail).toBeUndefined();
    expect(oneTime.calls.checkout[1]?.customerCreation).toBeUndefined();

    const recurring = fakeGateway("recurring");
    await createStripeAdapter(recurring.gateway, CONFIG).createCheckout({ uid: "u1", lookupKey: "premium_monthly" });
    expect(recurring.calls.checkout[0]?.customerCreation).toBeUndefined();
  });

  it("a pack's credits (price metadata) ride on the session and the payment intent, never from the client", async () => {
    // The session metadata drives the grant, the intent metadata the charge.refunded revoke.
    const { gateway, calls } = fakeGateway("one_time", { credits: "500" });
    await createStripeAdapter(gateway, CONFIG).createCheckout({ uid: "u1", lookupKey: "credits_pack_small" });
    expect(calls.checkout[0]?.metadata).toEqual({ uid: "u1", lookupKey: "credits_pack_small", credits: "500" });
    expect(calls.checkout[0]?.paymentIntentMetadata).toEqual({
      uid: "u1",
      lookupKey: "credits_pack_small",
      credits: "500",
    });
  });

  it("a metered plan's monthly_credits ride on the subscription, so every invoice carries them", async () => {
    const { gateway, calls } = fakeGateway("recurring", { monthly_credits: "1000" });
    await createStripeAdapter(gateway, CONFIG).createCheckout({ uid: "u1", lookupKey: "premium_metered_monthly" });
    expect(calls.checkout[0]?.subscription?.metadata).toEqual({
      uid: "u1",
      lookupKey: "premium_metered_monthly",
      monthly_credits: "1000",
    });
    expect(calls.checkout[0]?.metadata).toEqual({ uid: "u1", lookupKey: "premium_metered_monthly" });
  });
});

const CREATED = 1_700_000_000; // epoch seconds, as Stripe sends it
const OCCURRED = CREATED * 1000;

function event(type: string, object: Record<string, unknown>): StripeEvent {
  return { id: "evt_1", type, created: CREATED, data: { object } };
}

function subscription(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "sub_1",
    status: "active",
    customer: "cus_1",
    cancel_at_period_end: false,
    current_period_end: CREATED + 30 * 86_400,
    metadata: { uid: "u1", lookupKey: "premium_monthly" },
    items: { data: [{ price: { lookup_key: "premium_monthly" } }] },
    ...overrides,
  };
}

describe("mapEvent: the webhook event table", () => {
  it("a payment-mode completion grants Lifetime, with the customer link when Stripe made a customer", () => {
    const session = {
      id: "cs_1",
      payment_intent: "pi_1",
      mode: "payment",
      customer: "cus_1",
      metadata: { uid: "u1", lookupKey: "premium_lifetime" },
    };
    const purchase = { status: "lifetime", plan: "premium_lifetime", currentPeriodEnd: null, cancelAtPeriodEnd: false };
    expect(mapEvent(event("checkout.session.completed", session))).toEqual([
      { uid: "u1", occurredAt: OCCURRED, customerId: "cus_1", purchase: { id: "pi_1", ...purchase } },
    ]);
    // A promotion code that covers the whole price leaves no payment intent.
    const free = { ...session, payment_intent: null, customer: null };
    expect(mapEvent(event("checkout.session.completed", free))).toEqual([
      { uid: "u1", occurredAt: OCCURRED, purchase: { id: "cs_1", ...purchase } },
    ]);
  });

  it("a credit pack (metadata.credits) grants credits and links the customer, never Lifetime", () => {
    const deltas = mapEvent(
      event("checkout.session.completed", {
        mode: "payment",
        customer: "cus_1",
        metadata: { uid: "u1", lookupKey: "credits_pack_small", credits: "500" },
      }),
    );
    expect(deltas).toEqual([{ uid: "u1", occurredAt: OCCURRED, customerId: "cus_1", credits: { grant: 500 } }]);
  });

  const lifetimeSession = {
    mode: "payment",
    customer: "cus_1",
    metadata: { uid: "u1", lookupKey: "premium_lifetime" },
  };
  const packSession = {
    mode: "payment",
    customer: "cus_1",
    metadata: { uid: "u1", lookupKey: "credits_pack_small", credits: "500" },
  };

  it("a one-time purchase grants only once paid: unpaid at completion (ACH, SEPA), it waits for async success", () => {
    for (const status of ["paid", "no_payment_required"]) {
      const deltas = mapEvent(event("checkout.session.completed", { ...lifetimeSession, payment_status: status }));
      expect(deltas[0]?.purchase?.status, status).toBe("lifetime");
    }
    for (const session of [lifetimeSession, packSession]) {
      expect(mapEvent(event("checkout.session.completed", { ...session, payment_status: "unpaid" }))).toEqual([]);
    }
    const lifetime = mapEvent(
      event("checkout.session.async_payment_succeeded", { ...lifetimeSession, payment_status: "paid" }),
    );
    expect(lifetime[0]).toMatchObject({
      customerId: "cus_1",
      purchase: { status: "lifetime", plan: "premium_lifetime" },
    });
    const pack = mapEvent(
      event("checkout.session.async_payment_succeeded", { ...packSession, payment_status: "paid" }),
    );
    expect(pack[0]?.credits).toEqual({ grant: 500 });
  });

  it("every Stripe subscription status out of good standing is canceled; one never paid touches nothing", () => {
    const table: Array<[string, string | null]> = [
      ["trialing", "trialing"],
      ["active", "active"],
      ["past_due", "past_due"],
      ["canceled", "canceled"],
      ["unpaid", "canceled"],
      ["incomplete", null], // checkout not finished
      ["incomplete_expired", null], // and never will be: the customer may have paid in another one
      ["paused", "canceled"],
    ];
    for (const [stripeStatus, expected] of table) {
      const deltas = mapEvent(event("customer.subscription.updated", subscription({ status: stripeStatus })));
      if (expected === null) expect(deltas, stripeStatus).toEqual([]);
      else expect(deltas[0]?.purchase?.status, stripeStatus).toBe(expected);
    }
  });

  it("API 2025-03-31+ payloads carry the period end on the item, not the subscription", () => {
    const trialEnd = CREATED + 7 * 86_400;
    const deltas = mapEvent(
      event(
        "customer.subscription.created",
        subscription({
          status: "trialing",
          current_period_end: undefined,
          items: { data: [{ current_period_end: trialEnd, price: { lookup_key: "premium_monthly" } }] },
        }),
      ),
    );
    expect(deltas[0]?.purchase).toMatchObject({ currentPeriodEnd: trialEnd * 1000, plan: "premium_monthly" });
  });

  it("a planned cancellation ends on its date: the portal sets cancel_at, classic billing mode the flag", () => {
    const planned = (overrides: Record<string, unknown>) =>
      mapEvent(event("customer.subscription.updated", subscription(overrides)))[0]?.purchase;
    const end = CREATED + 20 * 86_400;
    expect(planned({ cancel_at: end })).toMatchObject({
      status: "active",
      cancelAtPeriodEnd: true,
      currentPeriodEnd: end * 1000,
    });
    expect(planned({ cancel_at_period_end: true })).toMatchObject({ cancelAtPeriodEnd: true });
    // Taken back in the portal before that date, it renews again.
    expect(planned({ cancel_at: null })).toMatchObject({
      cancelAtPeriodEnd: false,
      currentPeriodEnd: (CREATED + 30 * 86_400) * 1000,
    });
  });

  it("a metered plan's first invoice and every renewal reset the allowance, in either invoice shape", () => {
    const metadata = { uid: "u1", monthly_credits: "1000" };
    for (const shape of [{ subscription_details: { metadata } }, { parent: { subscription_details: { metadata } } }]) {
      const paid = (billing_reason: string) => mapEvent(event("invoice.paid", { billing_reason, ...shape }));
      for (const reason of ["subscription_create", "subscription_cycle"]) {
        expect(paid(reason), reason).toEqual([{ uid: "u1", occurredAt: OCCURRED, credits: { setAllowance: 1000 } }]);
      }
      // The invoice of a plan change opens no period: switching back and forth must not refill the credits.
      expect(paid("subscription_update")).toEqual([]);
    }
  });

  it("a refunded credit pack takes its credits back, status untouched", () => {
    const deltas = mapEvent(event("charge.refunded", { refunded: true, metadata: { uid: "u1", credits: "500" } }));
    expect(deltas).toEqual([{ uid: "u1", occurredAt: OCCURRED, credits: { grant: -500 } }]);
  });

  it("an event that is not ours (no uid) or not handled → no delta", () => {
    expect(mapEvent(event("customer.subscription.updated", subscription({ metadata: {} })))).toEqual([]);
    expect(mapEvent(event("customer.created", { metadata: { uid: "u1" } }))).toEqual([]);
  });
});

describe("webhook registration", () => {
  it("pnpm stripe:webhook asks for every event mapEvent acts on, in the SDK's API version", async (ctx) => {
    const webhookModule = new URL("../../payments/stripe/webhook.mjs", import.meta.url);
    if (!existsSync(webhookModule)) {
      ctx.skip(); // clone without the billing module: nothing registers a webhook
      return;
    }
    const { createWebhookEndpoint } = (await import(webhookModule.href)) as {
      createWebhookEndpoint(opts: { secretKey: string; url: string; fetchImpl: typeof fetch }): Promise<unknown>;
    };
    let posted = new URLSearchParams();
    await createWebhookEndpoint({
      secretKey: "sk_test_fake",
      url: "https://x.test/api/billing/webhook",
      fetchImpl: (_url, init) => {
        if (init?.method === "POST") posted = init.body as URLSearchParams;
        return Promise.resolve(Response.json({ id: "we_1", secret: "whsec_fake", data: [] }));
      },
    });
    expect(posted.get("api_version")).toBe(Stripe.API_VERSION);
    expect(posted.getAll("enabled_events[]").sort()).toEqual([
      "charge.refunded",
      "checkout.session.async_payment_succeeded",
      "checkout.session.completed",
      "customer.subscription.created",
      "customer.subscription.deleted",
      "customer.subscription.updated",
      "invoice.paid",
    ]);
  });
});
