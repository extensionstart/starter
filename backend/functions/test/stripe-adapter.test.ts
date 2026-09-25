import { existsSync } from "node:fs";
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
      clientReferenceId: "u1",
      allowPromotionCodes: true,
      automaticTax: false,
      metadata: { uid: "u1", lookupKey: "premium_monthly" },
      subscription: { metadata: { uid: "u1", lookupKey: "premium_monthly" } },
    });
    expect(calls.checkout[0]?.paymentMethodCollection).toBeUndefined();
  });

  it("card-free trials: trialDays > 0 sets if_required collection", async () => {
    const { gateway, calls } = fakeGateway("recurring");
    const adapter = createStripeAdapter(gateway, { ...CONFIG, trialDays: 7 });
    await adapter.createCheckout({ uid: "u1", lookupKey: "premium_monthly" });
    expect(calls.checkout[0]?.subscription?.trialDays).toBe(7);
    expect(calls.checkout[0]?.paymentMethodCollection).toBe("if_required");
  });

  it("trial-once: trialEligible false suppresses the configured trial", async () => {
    const { gateway, calls } = fakeGateway("recurring");
    const adapter = createStripeAdapter(gateway, { ...CONFIG, trialDays: 7 });
    await adapter.createCheckout({ uid: "u1", lookupKey: "premium_monthly", trialEligible: false });
    expect(calls.checkout[0]?.subscription?.trialDays).toBeUndefined();
    expect(calls.checkout[0]?.paymentMethodCollection).toBeUndefined();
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

  it("a first one-time purchase creates a Stripe customer, so the portal can open for it", async () => {
    const { gateway, calls } = fakeGateway("one_time");
    await createStripeAdapter(gateway, CONFIG).createCheckout({
      uid: "u1",
      lookupKey: "premium_lifetime",
      email: "a@b.test",
    });
    expect(calls.checkout[0]).toMatchObject({ customerCreation: "always", customerEmail: "a@b.test" });
  });

  it("customer_creation never rides with a known customer or a subscription (Stripe rejects both)", async () => {
    const oneTime = fakeGateway("one_time");
    await createStripeAdapter(oneTime.gateway, CONFIG).createCheckout({
      uid: "u1",
      lookupKey: "premium_lifetime",
      customerId: "cus_1",
    });
    expect(oneTime.calls.checkout[0]?.customerCreation).toBeUndefined();

    const recurring = fakeGateway("recurring");
    await createStripeAdapter(recurring.gateway, CONFIG).createCheckout({ uid: "u1", lookupKey: "premium_monthly" });
    expect(recurring.calls.checkout[0]?.customerCreation).toBeUndefined();
  });

  it("reuses a known customer id over the email", async () => {
    const { gateway, calls } = fakeGateway("recurring");
    const adapter = createStripeAdapter(gateway, CONFIG);
    await adapter.createCheckout({
      uid: "u1",
      lookupKey: "premium_monthly",
      email: "a@b.test",
      customerId: "cus_1",
    });
    expect(calls.checkout[0]?.customerId).toBe("cus_1");
    expect(calls.checkout[0]?.customerEmail).toBeUndefined();
  });

  it("falls back to the email for first-time buyers", async () => {
    const { gateway, calls } = fakeGateway("recurring");
    const adapter = createStripeAdapter(gateway, CONFIG);
    await adapter.createCheckout({ uid: "u1", lookupKey: "premium_monthly", email: "a@b.test" });
    expect(calls.checkout[0]?.customerId).toBeUndefined();
    expect(calls.checkout[0]?.customerEmail).toBe("a@b.test");
  });

  it("a pack's credits (price metadata) ride on the session AND the payment intent, never from the client", async () => {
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

  it("openPortal uses the configured return url", async () => {
    const { gateway, calls } = fakeGateway("recurring");
    const adapter = createStripeAdapter(gateway, CONFIG);
    await adapter.openPortal({ uid: "u1", customerId: "cus_1" });
    expect(calls.portal).toEqual([["cus_1", "https://x.test/account"]]);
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

describe("mapEvent — the webhook event table", () => {
  it("checkout.session.completed (payment mode) → lifetime entitlement", () => {
    const deltas = mapEvent(
      event("checkout.session.completed", {
        mode: "payment",
        client_reference_id: "u1",
        customer: "cus_1",
        metadata: { uid: "u1", lookupKey: "premium_lifetime" },
      }),
    );
    expect(deltas).toEqual([
      {
        uid: "u1",
        occurredAt: OCCURRED,
        patch: {
          status: "lifetime",
          plan: "premium_lifetime",
          currentPeriodEnd: null,
          cancelAtPeriodEnd: false,
          customerId: "cus_1",
        },
      },
    ]);
  });

  it("a payment session that created no customer (customer: null) still grants, without a link", () => {
    const deltas = mapEvent(
      event("checkout.session.completed", {
        mode: "payment",
        client_reference_id: "u1",
        customer: null,
        metadata: { uid: "u1", lookupKey: "premium_lifetime" },
      }),
    );
    expect(deltas[0]?.patch).toEqual({
      status: "lifetime",
      plan: "premium_lifetime",
      currentPeriodEnd: null,
      cancelAtPeriodEnd: false,
    });
  });

  it("checkout.session.completed (subscription mode) → records the customer link only", () => {
    const deltas = mapEvent(
      event("checkout.session.completed", {
        mode: "subscription",
        client_reference_id: "u1",
        customer: "cus_1",
        metadata: { uid: "u1", lookupKey: "premium_monthly" },
      }),
    );
    expect(deltas).toEqual([{ uid: "u1", occurredAt: OCCURRED, patch: { customerId: "cus_1" } }]);
  });

  it("checkout.session.completed without client_reference_id → no delta", () => {
    expect(mapEvent(event("checkout.session.completed", { mode: "payment" }))).toEqual([]);
  });

  it("a credit pack (metadata.credits) grants credits and links the customer, never Lifetime", () => {
    const deltas = mapEvent(
      event("checkout.session.completed", {
        mode: "payment",
        client_reference_id: "u1",
        customer: "cus_1",
        metadata: { uid: "u1", lookupKey: "credits_pack_small", credits: "500" },
      }),
    );
    expect(deltas).toEqual([
      { uid: "u1", occurredAt: OCCURRED, patch: { customerId: "cus_1" }, credits: { grant: 500 } },
    ]);
  });

  const lifetimeSession = {
    mode: "payment",
    client_reference_id: "u1",
    customer: "cus_1",
    metadata: { uid: "u1", lookupKey: "premium_lifetime" },
  };
  const packSession = {
    mode: "payment",
    client_reference_id: "u1",
    customer: "cus_1",
    metadata: { uid: "u1", lookupKey: "credits_pack_small", credits: "500" },
  };

  it("a one-time purchase still unpaid at completion (ACH, SEPA, Boleto) grants nothing yet", () => {
    for (const session of [lifetimeSession, packSession]) {
      expect(mapEvent(event("checkout.session.completed", { ...session, payment_status: "unpaid" }))).toEqual([]);
    }
  });

  it("checkout.session.async_payment_succeeded grants what completion held back", () => {
    const lifetime = mapEvent(
      event("checkout.session.async_payment_succeeded", { ...lifetimeSession, payment_status: "paid" }),
    );
    expect(lifetime[0]?.patch).toMatchObject({ status: "lifetime", plan: "premium_lifetime", customerId: "cus_1" });
    const pack = mapEvent(
      event("checkout.session.async_payment_succeeded", { ...packSession, payment_status: "paid" }),
    );
    expect(pack[0]?.credits).toEqual({ grant: 500 });
  });

  it.each(["paid", "no_payment_required"])("a completion with payment_status %s grants at once", (status) => {
    const deltas = mapEvent(event("checkout.session.completed", { ...lifetimeSession, payment_status: status }));
    expect(deltas[0]?.patch.status).toBe("lifetime");
  });

  it("a subscription session records the customer link whatever its payment status", () => {
    const deltas = mapEvent(
      event("checkout.session.completed", {
        mode: "subscription",
        payment_status: "unpaid",
        client_reference_id: "u1",
        customer: "cus_1",
      }),
    );
    expect(deltas).toEqual([{ uid: "u1", occurredAt: OCCURRED, patch: { customerId: "cus_1" } }]);
  });

  const statusTable: Array<[string, string | null]> = [
    ["trialing", "trialing"],
    ["active", "active"],
    ["past_due", "past_due"],
    ["canceled", "canceled"],
    ["unpaid", "canceled"],
    ["incomplete", null], // checkout not finished — never touch entitlements
    ["incomplete_expired", "canceled"],
    ["paused", "canceled"],
  ];
  it.each(statusTable)("customer.subscription.updated status=%s → %s", (stripeStatus, expected) => {
    const deltas = mapEvent(event("customer.subscription.updated", subscription({ status: stripeStatus })));
    if (expected === null) {
      expect(deltas).toEqual([]);
    } else {
      expect(deltas[0]?.patch.status).toBe(expected);
    }
  });

  it("subscription events carry plan, period end, cancel-pending and customer id", () => {
    const deltas = mapEvent(event("customer.subscription.updated", subscription({ cancel_at_period_end: true })));
    expect(deltas[0]?.patch).toEqual({
      status: "active",
      plan: "premium_monthly",
      currentPeriodEnd: (CREATED + 30 * 86_400) * 1000,
      cancelAtPeriodEnd: true,
      customerId: "cus_1",
    });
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
    expect(deltas[0]?.patch.currentPeriodEnd).toBe(trialEnd * 1000);
    expect(deltas[0]?.patch.plan).toBe("premium_monthly");
  });

  it("a trialing subscription marks trialUsed forever (trial-once)", () => {
    const deltas = mapEvent(event("customer.subscription.created", subscription({ status: "trialing" })));
    expect(deltas[0]?.patch.trialUsed).toBe(true);
    // Non-trial statuses never touch the flag (it must survive renewals).
    const active = mapEvent(event("customer.subscription.updated", subscription()));
    expect(active[0]?.patch).not.toHaveProperty("trialUsed");
  });

  it("subscription events without uid metadata → no delta (not ours)", () => {
    expect(mapEvent(event("customer.subscription.updated", subscription({ metadata: {} })))).toEqual([]);
  });

  it("customer.subscription.deleted → canceled, the monthly allowance with it (packs survive)", () => {
    const deltas = mapEvent(event("customer.subscription.deleted", subscription()));
    expect(deltas[0]?.patch).toEqual({
      status: "canceled",
      cancelAtPeriodEnd: false,
      currentPeriodEnd: null,
    });
    expect(deltas[0]?.credits).toEqual({ setAllowance: null });
  });

  it("invoice.paid of a metered plan resets the allowance, in either invoice shape", () => {
    const metadata = { uid: "u1", monthly_credits: "1000" };
    for (const invoice of [
      { subscription_details: { metadata } },
      { parent: { subscription_details: { metadata } } },
    ]) {
      expect(mapEvent(event("invoice.paid", invoice))).toEqual([
        { uid: "u1", occurredAt: OCCURRED, patch: {}, credits: { setAllowance: 1000 } },
      ]);
    }
  });

  it("invoice.paid of a plan without monthly_credits → no delta", () => {
    expect(mapEvent(event("invoice.paid", { subscription_details: { metadata: { uid: "u1" } } }))).toEqual([]);
    expect(mapEvent(event("invoice.paid", {}))).toEqual([]);
  });

  it("charge.refunded with uid metadata → lifetime revoked", () => {
    const deltas = mapEvent(event("charge.refunded", { refunded: true, metadata: { uid: "u1" } }));
    expect(deltas[0]?.patch).toEqual({ status: "refunded", plan: null });
  });

  it("a refunded credit pack takes its credits back, status untouched", () => {
    const deltas = mapEvent(event("charge.refunded", { refunded: true, metadata: { uid: "u1", credits: "500" } }));
    expect(deltas).toEqual([{ uid: "u1", occurredAt: OCCURRED, patch: {}, credits: { grant: -500 } }]);
  });

  it("charge.refunded partial (refunded=false) or foreign charge → no delta", () => {
    expect(mapEvent(event("charge.refunded", { refunded: false, metadata: { uid: "u1" } }))).toEqual([]);
    expect(mapEvent(event("charge.refunded", { refunded: true, metadata: {} }))).toEqual([]);
  });

  it("unhandled event types → no delta", () => {
    expect(mapEvent(event("customer.created", { metadata: { uid: "u1" } }))).toEqual([]);
  });
});

describe("webhook registration", () => {
  it("pnpm stripe:webhook subscribes to every event mapEvent acts on", async (ctx) => {
    const webhookModule = new URL("../../payments/stripe/webhook.mjs", import.meta.url);
    if (!existsSync(webhookModule)) {
      ctx.skip(); // clone without the billing module: nothing registers a webhook
      return;
    }
    const { EVENTS } = (await import(webhookModule.href)) as { EVENTS: string[] };
    for (const type of [
      "checkout.session.completed",
      "checkout.session.async_payment_succeeded",
      "invoice.paid",
      "customer.subscription.created",
      "customer.subscription.updated",
      "customer.subscription.deleted",
      "charge.refunded",
    ]) {
      expect(EVENTS).toContain(type);
    }
  });
});

describe("catalog", () => {
  it("listPrices normalizes the gateway's rows, credits from metadata", async () => {
    const { gateway } = fakeGateway("recurring");
    gateway.listPrices = async () => [
      { lookupKey: "premium_yearly", amount: 3999, currency: "usd", interval: "year", intervalCount: 1 },
      { lookupKey: "credits_pack_small", amount: 499, currency: "USD", interval: null, metadata: { credits: "500" } },
    ];
    await expect(createStripeAdapter(gateway, CONFIG).listPrices()).resolves.toEqual([
      {
        lookupKey: "premium_yearly",
        amount: 3999,
        currency: "usd",
        interval: "year",
        intervalCount: 1,
        credits: null,
        monthlyCredits: null,
      },
      {
        lookupKey: "credits_pack_small",
        amount: 499,
        currency: "usd",
        interval: null,
        intervalCount: 1,
        credits: 500,
        monthlyCredits: null,
      },
    ]);
  });
});
