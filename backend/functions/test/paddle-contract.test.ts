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
import { WebhookVerificationError } from "../src/billing/types.js";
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

function encodePaddle(event: CanonicalEvent): { type: string; data: Record<string, unknown> } {
  switch (event.kind) {
    case "checkoutSubscription":
      return {
        type: "transaction.completed",
        data: {
          origin: "web",
          subscription_id: "sub_1",
          customer_id: event.customerId,
          custom_data: { uid: event.uid, lookupKey: "premium_monthly" },
        },
      };
    case "checkoutLifetime":
      return {
        type: "transaction.completed",
        data: {
          origin: "web",
          subscription_id: null,
          customer_id: event.customerId,
          custom_data: { uid: event.uid, lookupKey: event.plan },
        },
      };
    case "subscriptionStatus":
      return {
        type: "subscription.updated",
        data: {
          status: event.status,
          customer_id: event.customerId,
          custom_data: { uid: event.uid, lookupKey: event.plan },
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
          custom_data: {
            uid: event.uid,
            lookupKey: "premium_metered_monthly",
            monthly_credits: String(event.monthlyCredits),
          },
        },
      };
    case "subscriptionDeleted":
      return {
        type: "subscription.canceled",
        data: { status: "canceled", custom_data: { uid: event.uid } },
      };
    case "refund":
    case "partialRefund":
      return {
        type: "adjustment.updated",
        data: {
          action: "refund",
          type: event.kind === "refund" ? "full" : "partial",
          status: "approved",
          transaction_id: `txn_for_${event.uid}`,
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
let lastTransaction: { items: Array<{ price_id: string }> } | null = null;

/** txn_for_<uid> → custom_data.uid = <uid>; empty uid encodes a foreign txn. */
function fakeFetch(url: string | URL | Request, init?: RequestInit): Promise<Response> {
  const href = String(url);
  if (href.includes("/prices?")) {
    return Promise.resolve(Response.json({ data: PRICES }));
  }
  if (href.endsWith("/transactions") && init?.method === "POST") {
    lastTransaction = JSON.parse(String(init.body)) as { items: Array<{ price_id: string }> };
    return Promise.resolve(Response.json({ data: { checkout: { url: "https://buyer.example/pay?_ptxn=txn_new" } } }));
  }
  if (/\/transactions\/txn_for_/.test(href)) {
    const uid = href.slice(href.indexOf("txn_for_") + "txn_for_".length);
    return Promise.resolve(Response.json({ data: { custom_data: { uid }, subscription_id: null } }));
  }
  if (/\/customers\/.+\/portal-sessions$/.test(href)) {
    return Promise.resolve(
      Response.json({ data: { urls: { general: { overview: "https://paddle.com/portal/session" } } } }),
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

  it("a renewal resets the monthly allowance; a plan change or one-off charge resets nothing", async () => {
    const rawBody = envelope("evt_cycle", T, "transaction.completed", {
      origin: "subscription_recurring",
      subscription_id: "sub_1",
      customer_id: "ctm_3",
      custom_data: { uid: "u3", lookupKey: "metered_monthly", monthly_credits: "1000" },
    });
    const headers = signedHeaders(rawBody, T);
    const result = await adapter.handleWebhook(rawBody, (name) => headers[name.toLowerCase()]);
    expect(result.deltas).toEqual([
      { uid: "u3", occurredAt: T, patch: { customerId: "ctm_3" }, credits: { setAllowance: 1000 } },
    ]);
    // A plan change or a one-off charge opens no period: no allowance reset.
    for (const origin of ["subscription_update", "subscription_charge", "subscription_payment_method_change"]) {
      const body = envelope(`evt_${origin}`, T, "transaction.completed", {
        origin,
        subscription_id: "sub_1",
        customer_id: "ctm_3",
        custom_data: { uid: "u3", lookupKey: "metered_monthly", monthly_credits: "1000" },
      });
      const signed = signedHeaders(body, T);
      const other = await adapter.handleWebhook(body, (name) => signed[name.toLowerCase()]);
      expect(other.deltas, origin).toEqual([{ uid: "u3", occurredAt: T, patch: { customerId: "ctm_3" } }]);
    }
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
            data: { custom_data: { uid: "u5", credits: "500" }, subscription_id: null },
          }),
        );
      }
      return fakeFetch(url, init);
    };
    const packAdapter = makeAdapter({ fetchImpl: packFetch as typeof fetch });
    const headers = signedHeaders(rawBody, T);
    const result = await packAdapter.handleWebhook(rawBody, (name) => headers[name.toLowerCase()]);
    expect(result.deltas).toEqual([{ uid: "u5", occurredAt: T, patch: {}, credits: { grant: -500 } }]);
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
