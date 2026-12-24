/**
 * The Paddle adapter through the shared BillingAdapter contract. The kit
 * verifies Paddle's signatures itself, so the binding signs every payload
 * for real (an HMAC-SHA256 of `${ts}:${rawBody}`) and the suite covers
 * verification and mapping together. The fake fetch answers the catalog,
 * transaction, portal and transaction-lookup endpoints.
 */
import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createPaddleAdapter, type PaddleConfig } from "../src/billing/paddle.js";
import { NoBillingAccountError, WebhookVerificationError } from "../src/billing/types.js";
import { runBillingAdapterContract, type CanonicalEvent } from "./adapter-contract.js";

const SECRET = "pdl_ntfset_test_secret";

function signedHeaders(body: string, at: number): Record<string, string> {
  const ts = String(Math.floor(at / 1000));
  const h1 = createHmac("sha256", SECRET).update(`${ts}:${body}`).digest("hex");
  return { "paddle-signature": `ts=${ts};h1=${h1}` };
}

function envelope(eventId: string, at: number, type: string, data: Record<string, unknown>): string {
  return JSON.stringify({
    event_id: eventId,
    event_type: type,
    occurred_at: new Date(at).toISOString(),
    data,
  });
}

/** The fake API below finds a transaction's uid in its id. */
function transactionId(event: { uid: string; paymentId?: string }): string {
  return `txn_${event.paymentId ?? "1"}_for_${event.uid}`;
}

/** The items of a transaction or a subscription, with the seller's data on the price. */
function sold(custom_data: Record<string, string> | null) {
  return [{ price: { custom_data } }];
}

function encodePaddle(event: CanonicalEvent): { type: string; data: Record<string, unknown> } {
  switch (event.kind) {
    case "checkoutSubscription":
      return {
        type: "transaction.completed",
        data: {
          origin: "web",
          subscription_id: "sub_1",
          customer_id: event.customerId,
          custom_data: { uid: event.uid },
          items: sold({ lookup_key: "premium_monthly" }),
        },
      };
    case "checkoutLifetime":
      return {
        type: "transaction.completed",
        data: {
          id: transactionId(event),
          origin: "web",
          subscription_id: null,
          customer_id: event.customerId,
          custom_data: { uid: event.uid },
          items: sold({ lookup_key: event.plan }),
        },
      };
    case "subscriptionStatus":
      return {
        type: "subscription.updated",
        data: {
          id: event.subscriptionId ?? "sub_1",
          status: event.status,
          customer_id: event.customerId,
          custom_data: { uid: event.uid },
          items: sold({ lookup_key: event.plan }),
          scheduled_change: event.cancelAtPeriodEnd === true ? { action: "cancel" } : null,
          ...(event.periodEnd !== undefined
            ? { current_billing_period: { ends_at: new Date(event.periodEnd).toISOString() } }
            : {}),
        },
      };
    case "meteredFirstPeriod":
      return {
        type: "transaction.completed",
        data: {
          origin: "api", // the kit creates checkout transactions through the API
          subscription_id: "sub_1",
          customer_id: event.customerId,
          custom_data: { uid: event.uid },
          items: sold({ lookup_key: "premium_metered_monthly", monthly_credits: String(event.monthlyCredits) }),
        },
      };
    case "subscriptionDeleted":
      return {
        type: "subscription.canceled",
        data: { id: event.subscriptionId ?? "sub_1", status: "canceled", custom_data: { uid: event.uid } },
      };
    case "foreignPurchase":
      return {
        type: "transaction.completed",
        data: {
          id: "txn_other",
          origin: "web",
          subscription_id: null,
          customer_id: "ctm_1",
          // Paddle.js takes any custom data from the browser, with the public client-side token.
          custom_data: { uid: event.uid, lookupKey: "premium_lifetime", credits: "1000000" },
          items: sold(null),
        },
      };
    case "refund":
    case "partialRefund":
      return {
        type: "adjustment.updated",
        data: {
          action: "refund",
          type: event.kind === "refund" ? "full" : "partial",
          status: "approved",
          transaction_id: transactionId(event),
        },
      };
  }
}

const PRICES = [
  {
    id: "pri_monthly_trial",
    status: "active",
    custom_data: { lookup_key: "premium_monthly", trial: "true" },
    unit_price: { amount: "499", currency_code: "USD" },
    billing_cycle: { interval: "month", frequency: 1 },
  },
  {
    id: "pri_monthly",
    status: "active",
    custom_data: { lookup_key: "premium_monthly" },
    unit_price: { amount: "499", currency_code: "USD" },
    billing_cycle: { interval: "month", frequency: 1 },
  },
  {
    id: "pri_pack",
    status: "active",
    custom_data: { lookup_key: "credits_500", credits: "500" },
    unit_price: { amount: "999", currency_code: "USD" },
    billing_cycle: null,
  },
];

/** The last transaction the fake API created. */
let lastTransaction: { items: Array<{ price_id: string; quantity: number }>; custom_data: unknown } | null = null;

/** txn_<n>_for_<uid> → custom_data.uid = <uid>; empty uid encodes a foreign txn. */
function fakeFetch(url: string | URL | Request, init?: RequestInit): Promise<Response> {
  const href = String(url);
  if (href.includes("/prices?")) {
    return Promise.resolve(Response.json({ data: PRICES }));
  }
  if (href.endsWith("/transactions") && init?.method === "POST") {
    lastTransaction = JSON.parse(String(init.body)) as typeof lastTransaction;
    return Promise.resolve(Response.json({ data: { checkout: { url: "https://buyer.example/pay?_ptxn=txn_new" } } }));
  }
  if (/\/transactions\/txn_\d+_for_/.test(href)) {
    const uid = href.slice(href.indexOf("_for_") + "_for_".length);
    const items = sold({ lookup_key: "premium_lifetime" });
    return Promise.resolve(Response.json({ data: { custom_data: { uid }, subscription_id: null, items } }));
  }
  if (/\/customers\/.+\/portal-sessions$/.test(href)) {
    return Promise.resolve(
      Response.json({
        data: { urls: { general: { overview: "https://portal.paddle.test/cpl_1?action=overview&token=pga_secret" } } },
      }),
    );
  }
  return Promise.resolve(new Response("not found", { status: 404 }));
}

function makeAdapter(overrides: Partial<PaddleConfig> = {}) {
  return createPaddleAdapter({
    apiKey: "pdl_sdbx_apikey_test",
    webhookSecret: SECRET,
    trialDays: 7,
    fetchImpl: fakeFetch as typeof fetch,
    timestampToleranceMs: Number.POSITIVE_INFINITY,
    ...overrides,
  });
}

runBillingAdapterContract("paddle", () => ({
  adapter: makeAdapter(),
  encode: (event, deliveredAt) => {
    const { type, data } = encodePaddle(event);
    const rawBody = envelope(event.eventId, event.at, type, data);
    return { rawBody, headers: signedHeaders(rawBody, deliveredAt) };
  },
}));

describe("Paddle adapter specifics", () => {
  const adapter = makeAdapter();
  const T = 1_700_000_000_000;

  it("checkout takes the trial price variant only when a trial is on offer and the account never had one", async () => {
    await expect(
      adapter.createCheckout({ uid: "u1", lookupKey: "premium_monthly", trialEligible: true }),
    ).resolves.toEqual({ url: "https://buyer.example/pay?_ptxn=txn_new" });
    expect(lastTransaction?.items[0]?.price_id).toBe("pri_monthly_trial");
    await adapter.createCheckout({ uid: "u1", lookupKey: "premium_monthly", trialEligible: false });
    expect(lastTransaction?.items[0]?.price_id).toBe("pri_monthly");
    // Variants seeded before BILLING_TRIAL_DAYS went to 0 stay in the catalog.
    await makeAdapter({ trialDays: 0 }).createCheckout({
      uid: "u1",
      lookupKey: "premium_monthly",
      trialEligible: true,
    });
    expect(lastTransaction?.items[0]?.price_id).toBe("pri_monthly");
  });

  it("the portal link signs nobody in: the recorded customer is whoever's email was typed at checkout", async () => {
    const { url } = await adapter.openPortal({ uid: "u1", customerId: "ctm_1" });
    expect(url).toBe("https://portal.paddle.test/cpl_1?action=overview");
    await expect(adapter.openPortal({ uid: "u1", customerId: null })).rejects.toBeInstanceOf(NoBillingAccountError);
  });

  it("checkout sends only fields Paddle's API has, which takes no email", async () => {
    await adapter.createCheckout({ uid: "u1", lookupKey: "credits_500", email: "buyer@example.com" });
    expect(lastTransaction).toEqual({ items: [{ price_id: "pri_pack", quantity: 1 }], custom_data: { uid: "u1" } });
  });

  it("a tampered payload, or a signed one that is not an event, fails verification", async () => {
    const rawBody = envelope("evt_1", T, "subscription.updated", {
      status: "active",
      custom_data: { uid: "u1" },
    });
    const headers = signedHeaders(rawBody, T);
    const tampered = rawBody.replace("u1", "u2");
    await expect(adapter.handleWebhook(tampered, (name) => headers[name.toLowerCase()])).rejects.toThrow(
      /signature verification failed/,
    );
    // A signed payload that is not an event is rejected like a bad signature.
    for (const body of ['{"event_type":"transaction.completed","data":{}}', "not json", "null"]) {
      const signed = signedHeaders(body, T);
      await expect(adapter.handleWebhook(body, (name) => signed[name.toLowerCase()])).rejects.toBeInstanceOf(
        WebhookVerificationError,
      );
    }
  });

  /** The deltas of one signed event. */
  const deltasOf = async (type: string, data: Record<string, unknown>) => {
    const rawBody = envelope("evt_1", T, type, data);
    const headers = signedHeaders(rawBody, T);
    return (await adapter.handleWebhook(rawBody, (name) => headers[name.toLowerCase()])).deltas;
  };

  it("a renewal resets the monthly allowance; a plan change or one-off charge resets nothing", async () => {
    const transaction = (origin: string) =>
      deltasOf("transaction.completed", {
        origin,
        subscription_id: "sub_1",
        customer_id: "ctm_3",
        custom_data: { uid: "u3" },
        items: sold({ lookup_key: "metered_monthly", monthly_credits: "1000" }),
      });
    expect(await transaction("subscription_recurring")).toEqual([
      { uid: "u3", occurredAt: T, customerId: "ctm_3", credits: { setAllowance: 1000 } },
    ]);
    // A plan change or a one-off charge opens no period: no allowance reset.
    for (const origin of ["subscription_update", "subscription_charge", "subscription_payment_method_change"]) {
      expect(await transaction(origin), origin).toEqual([{ uid: "u3", occurredAt: T, customerId: "ctm_3" }]);
    }
  });

  it("the price says what was bought, whatever custom data the customer's browser sent", async () => {
    const bought = {
      customer_id: "ctm_1",
      origin: "web",
      custom_data: { uid: "u1", lookupKey: "premium_lifetime", credits: "1000000", monthly_credits: "1000000" },
    };
    const link = { uid: "u1", occurredAt: T, customerId: "ctm_1" };
    expect(
      await deltasOf("transaction.completed", {
        ...bought,
        id: "txn_1",
        subscription_id: null,
        items: sold({ lookup_key: "credits_500", credits: "500" }),
      }),
    ).toEqual([{ ...link, credits: { grant: 500 } }]);
    // A free trial's zero-amount transaction.
    expect(
      await deltasOf("transaction.completed", {
        ...bought,
        id: "txn_2",
        subscription_id: "sub_1",
        items: sold({ lookup_key: "premium_monthly", trial: "true" }),
      }),
    ).toEqual([link]);
    // A subscription to something else in the same account opens nothing.
    const other = { ...bought, id: "sub_2", items: sold(null) };
    expect(await deltasOf("subscription.created", { ...other, status: "active" })).toEqual([]);
    // An end always counts.
    expect((await deltasOf("subscription.canceled", { ...other, status: "canceled" }))[0]?.purchase).toMatchObject({
      id: "sub_2",
      status: "canceled",
    });
  });

  it("a chargeback takes the purchase back like a full refund, on its early warning too", async () => {
    const adjustment = (action: string, status = "approved") =>
      deltasOf("adjustment.created", { action, status, type: "partial", transaction_id: "txn_1_for_u1" });
    for (const action of ["chargeback", "chargeback_warning"]) {
      expect((await adjustment(action))[0]?.purchase, action).toMatchObject({ id: "txn_1_for_u1", status: "refunded" });
    }
    expect(await adjustment("chargeback_reverse")).toEqual([]);
    expect(await adjustment("chargeback", "reversed")).toEqual([]);
  });

  it("three packs in one checkout are three times the credits", async () => {
    const [item] = sold({ lookup_key: "credits_500", credits: "500" });
    const bought = {
      id: "txn_1",
      origin: "api",
      subscription_id: null,
      customer_id: "ctm_1",
      custom_data: { uid: "u1" },
    };
    expect(await deltasOf("transaction.completed", { ...bought, items: [{ ...item, quantity: 3 }] })).toEqual([
      { uid: "u1", occurredAt: T, customerId: "ctm_1", credits: { grant: 1500 } },
    ]);
  });

  it("refunded credit pack claws the grant back via the transaction lookup", async () => {
    const rawBody = envelope("evt_refund", T, "adjustment.updated", {
      action: "refund",
      type: "full",
      status: "approved",
      transaction_id: "txn_pack",
    });
    const packFetch: typeof fakeFetch = (url, init) => {
      if (/\/transactions\/txn_pack$/.test(String(url))) {
        return Promise.resolve(
          Response.json({
            data: {
              custom_data: { uid: "u5" },
              subscription_id: null,
              items: sold({ lookup_key: "credits_500", credits: "500" }),
            },
          }),
        );
      }
      return fakeFetch(url, init);
    };
    const packAdapter = makeAdapter({ fetchImpl: packFetch as typeof fetch });
    const headers = signedHeaders(rawBody, T);
    const result = await packAdapter.handleWebhook(rawBody, (name) => headers[name.toLowerCase()]);
    expect(result.deltas).toEqual([{ uid: "u5", occurredAt: T, credits: { grant: -500 } }]);
  });
});

describe("Paddle adapter catalog", () => {
  it("follows every cursor page, and only on its own host", async () => {
    const requested: string[] = [];
    const pagedFetch: typeof fakeFetch = (url, init) => {
      const href = String(url);
      if (!href.includes("/prices?")) return fakeFetch(url, init);
      requested.push(href);
      return Promise.resolve(
        Response.json(
          href.includes("after=")
            ? { data: [PRICES[2]], meta: { pagination: { has_more: false, next: null } } }
            : {
                data: [PRICES[1]],
                // Paddle's `next` is a full URL; the key must not follow it elsewhere.
                meta: {
                  pagination: { has_more: true, next: "https://elsewhere.test/prices?after=pri_monthly&per_page=200" },
                },
              },
        ),
      );
    };
    const adapter = makeAdapter({ trialDays: 0, fetchImpl: pagedFetch as typeof fetch });
    expect((await adapter.listPrices()).map((price) => price.lookupKey)).toEqual(["premium_monthly", "credits_500"]);
    expect(requested).toEqual([
      "https://api.paddle.com/prices?status=active&per_page=200&include=product",
      "https://api.paddle.com/prices?after=pri_monthly&per_page=200",
    ]);
    // The pack lives on page 2.
    await expect(adapter.createCheckout({ uid: "u1", lookupKey: "credits_500" })).resolves.toEqual({
      url: "https://buyer.example/pay?_ptxn=txn_new",
    });
  });
});
