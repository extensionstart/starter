/**
 * Live test-clock lifecycle — real Stripe test mode, simulated time.
 *
 *   STRIPE_SECRET_KEY=sk_test_… pnpm test:lifecycle
 *
 * Creates a test-clock customer, runs a trialing subscription through
 * trial → active → cancel-at-period-end → canceled by advancing the clock,
 * and feeds each REAL subscription object through the adapter's event
 * mapping + entitlement pipeline, asserting the states the extension would
 * see. Skipped without a key (unit CI); requires seeded prices
 * (`pnpm seed:stripe`). Cleans up its clock (which cascades to the
 * customer/subscription).
 */
import Stripe from "stripe";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mapEvent, type StripeEvent } from "../src/billing/stripe-adapter.js";
import { applyDelta } from "../src/billing/entitlements.js";
import { consumeFromDoc } from "../src/billing/credits.js";
import { DEFAULT_ENTITLEMENTS, type EntitlementDoc } from "../src/billing/types.js";

const KEY = process.env["STRIPE_SECRET_KEY"];
const DAY = 86_400;

describe.skipIf(!KEY)("Stripe test-clock lifecycle", () => {
  const stripe = new Stripe(KEY ?? "unused");
  let clockId: string;
  let customerId: string;
  let subscriptionId: string;
  let priceId: string;
  let doc: EntitlementDoc = DEFAULT_ENTITLEMENTS;
  let eventCounter = 0;

  /** Feed a live subscription object through the same path a webhook takes. */
  const applySubscriptionEvent = (
    type: "customer.subscription.created" | "customer.subscription.updated" | "customer.subscription.deleted",
    subscription: Stripe.Subscription,
  ) => {
    const event: StripeEvent = {
      id: `evt_test_${++eventCounter}`,
      type,
      created: Math.floor(Date.now() / 1000),
      data: { object: subscription as unknown as Record<string, unknown> },
    };
    for (const delta of mapEvent(event)) doc = applyDelta(doc, delta);
  };

  const advanceTo = async (epochSeconds: number) => {
    await stripe.testHelpers.testClocks.advance(clockId, { frozen_time: epochSeconds });
    for (let i = 0; i < 60; i++) {
      const clock = await stripe.testHelpers.testClocks.retrieve(clockId);
      if (clock.status === "ready") return;
      await new Promise((r) => setTimeout(r, 2000));
    }
    throw new Error("test clock did not settle");
  };

  const currentSubscription = () => stripe.subscriptions.retrieve(subscriptionId, { expand: ["items"] });

  beforeAll(async () => {
    const prices = await stripe.prices.list({ lookup_keys: ["premium_monthly"], limit: 1 });
    const price = prices.data[0];
    if (!price) throw new Error("premium_monthly price missing — run `pnpm seed:stripe` first");
    priceId = price.id;

    const clock = await stripe.testHelpers.testClocks.create({
      frozen_time: Math.floor(Date.now() / 1000),
    });
    clockId = clock.id;

    const customer = await stripe.customers.create({
      test_clock: clockId,
      email: "lifecycle@extensionstart.test",
      payment_method: "pm_card_visa",
      invoice_settings: { default_payment_method: "pm_card_visa" },
    });
    customerId = customer.id;
  }, 60_000);

  afterAll(async () => {
    if (clockId) await stripe.testHelpers.testClocks.del(clockId).catch(() => undefined);
  });

  it("trial start → paid, trialing, trialUsed", async () => {
    const subscription = await stripe.subscriptions.create({
      customer: customerId,
      items: [{ price: priceId }],
      trial_period_days: 7,
      metadata: { uid: "clock-user" },
    });
    subscriptionId = subscription.id;
    applySubscriptionEvent("customer.subscription.created", subscription);

    expect(subscription.status).toBe("trialing");
    expect(doc).toMatchObject({ paid: true, status: "trialing", trialUsed: true, plan: "premium_monthly" });
  }, 60_000);

  it("trial end → active (real invoice paid under the clock)", async () => {
    const clock = await stripe.testHelpers.testClocks.retrieve(clockId);
    await advanceTo(clock.frozen_time + 8 * DAY);

    const subscription = await currentSubscription();
    applySubscriptionEvent("customer.subscription.updated", subscription);

    expect(subscription.status).toBe("active");
    expect(doc).toMatchObject({ paid: true, status: "active", trialUsed: true });
  }, 180_000);

  it("cancel at period end → still paid, cancel-pending", async () => {
    const subscription = await stripe.subscriptions.update(subscriptionId, {
      cancel_at_period_end: true,
    });
    applySubscriptionEvent("customer.subscription.updated", subscription);

    expect(doc).toMatchObject({ paid: true, status: "active", cancelAtPeriodEnd: true });
  }, 60_000);

  it("period end → canceled, access revoked", async () => {
    const clock = await stripe.testHelpers.testClocks.retrieve(clockId);
    await advanceTo(clock.frozen_time + 32 * DAY);

    const subscription = await currentSubscription();
    applySubscriptionEvent(
      subscription.status === "canceled" ? "customer.subscription.deleted" : "customer.subscription.updated",
      subscription,
    );

    expect(subscription.status).toBe("canceled");
    expect(doc).toMatchObject({ paid: false, status: "canceled", trialUsed: true });
  }, 180_000);
});

/**
 * Credits allowance lifecycle against REAL invoice.paid payloads.
 * The unit suite covers the arithmetic; what only a live run can pin down is
 * the invoice event SHAPE — where subscription metadata (uid +
 * monthly_credits) actually surfaces (`subscription_details` pre-basil,
 * `parent.subscription_details` from the 2025-03 basil API). Requires the
 * seeded `premium_metered_monthly` price (`pnpm seed:stripe`).
 */
describe.skipIf(!KEY)("credits allowance lifecycle", () => {
  const stripe = new Stripe(KEY ?? "unused");
  let clockId: string;
  let customerId: string;
  let subscriptionId: string;
  let priceId: string;
  let doc: EntitlementDoc = DEFAULT_ENTITLEMENTS;
  let eventCounter = 0;

  const applyInvoicePaid = (invoice: Stripe.Invoice) => {
    const event: StripeEvent = {
      id: `evt_credits_${++eventCounter}`,
      type: "invoice.paid",
      created: Math.floor(Date.now() / 1000),
      data: { object: invoice as unknown as Record<string, unknown> },
    };
    const deltas = mapEvent(event);
    expect(deltas).toHaveLength(1); // the shape assertion this suite exists for
    for (const delta of deltas) doc = applyDelta(doc, delta);
  };

  const latestPaidInvoice = async () => {
    const invoices = await stripe.invoices.list({ subscription: subscriptionId, limit: 1 });
    const invoice = invoices.data[0];
    if (!invoice) throw new Error("no invoice for the metered subscription");
    expect(invoice.status).toBe("paid");
    return invoice;
  };

  const advanceTo = async (epochSeconds: number) => {
    await stripe.testHelpers.testClocks.advance(clockId, { frozen_time: epochSeconds });
    for (let i = 0; i < 60; i++) {
      const clock = await stripe.testHelpers.testClocks.retrieve(clockId);
      if (clock.status === "ready") return;
      await new Promise((r) => setTimeout(r, 2000));
    }
    throw new Error("test clock did not settle");
  };

  beforeAll(async () => {
    const prices = await stripe.prices.list({ lookup_keys: ["premium_metered_monthly"], limit: 1 });
    const price = prices.data[0];
    if (!price) throw new Error("premium_metered_monthly price missing — run `pnpm seed:stripe` first");
    priceId = price.id;
    expect(price.metadata["monthly_credits"]).toBe("1000");

    const clock = await stripe.testHelpers.testClocks.create({
      frozen_time: Math.floor(Date.now() / 1000),
    });
    clockId = clock.id;
    const customer = await stripe.customers.create({
      test_clock: clockId,
      email: "credits@extensionstart.test",
      payment_method: "pm_card_visa",
      invoice_settings: { default_payment_method: "pm_card_visa" },
    });
    customerId = customer.id;
  }, 60_000);

  afterAll(async () => {
    if (clockId) await stripe.testHelpers.testClocks.del(clockId).catch(() => undefined);
  });

  it("first paid invoice grants the monthly allowance", async () => {
    // Metadata as the checkout path would set it (subscription_data.metadata).
    const subscription = await stripe.subscriptions.create({
      customer: customerId,
      items: [{ price: priceId }],
      metadata: { uid: "credits-user", monthly_credits: "1000" },
    });
    subscriptionId = subscription.id;
    applyInvoicePaid(await latestPaidInvoice());
    expect(doc).toMatchObject({ creditsRemaining: 1000, creditsAllowance: 1000, packCreditsRemaining: 0 });
  }, 60_000);

  it("renewal resets the allowance: packs roll over, unused allowance does not", async () => {
    // Between invoices: spend 600 and buy a 500-credit pack (both paths are
    // unit-tested; here they set up the reset arithmetic on real events).
    const spent = consumeFromDoc(doc, 600);
    expect(spent.ok).toBe(true);
    if (spent.ok) doc = spent.doc;
    doc = applyDelta(doc, {
      uid: "credits-user",
      occurredAt: Date.now(),
      patch: {},
      credits: { grant: 500 },
    });
    expect(doc).toMatchObject({ creditsRemaining: 900, packCreditsRemaining: 500 });

    const clock = await stripe.testHelpers.testClocks.retrieve(clockId);
    await advanceTo(clock.frozen_time + 32 * DAY);
    applyInvoicePaid(await latestPaidInvoice());
    // 500 rollover pack credits + a fresh 1000 allowance; the 400 unused
    // allowance credits are gone.
    expect(doc).toMatchObject({ creditsRemaining: 1500, creditsAllowance: 1000, packCreditsRemaining: 500 });
  }, 180_000);
});
