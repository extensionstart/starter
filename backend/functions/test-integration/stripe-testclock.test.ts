/**
 * A subscription's lifecycle in real Stripe test mode, on a test clock:
 *
 *   STRIPE_SECRET_KEY=sk_test_… pnpm test:lifecycle
 *
 * It runs a trialing subscription through trial, active, cancel at period
 * end and canceled by advancing the clock, feeds each real subscription
 * object through the adapter's mapping and the entitlement pipeline, and
 * asserts the states the extension would see. Skipped without a key; needs
 * the seeded prices (`pnpm seed:stripe`). Deleting the clock at the end
 * deletes its customer and subscription too.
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
    if (!price) throw new Error("premium_monthly price missing: run `pnpm seed:stripe` first");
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
    // What the customer portal does: a date in cancel_at, cancel_at_period_end stays false.
    const subscription = await stripe.subscriptions.update(subscriptionId, { cancel_at: "min_period_end" });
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
 * The credit allowance against real invoice.paid payloads. The unit suite
 * covers the arithmetic; only a live run pins down where the subscription's
 * metadata (uid, monthly_credits) lands on the invoice
 * (`subscription_details` before the 2025-03 basil API,
 * `parent.subscription_details` from it on). Needs the seeded
 * `premium_metered_monthly` price (`pnpm seed:stripe`).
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
    if (!price) throw new Error("premium_metered_monthly price missing: run `pnpm seed:stripe` first");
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
