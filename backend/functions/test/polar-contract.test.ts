/**
 * The Polar adapter through the shared BillingAdapter contract. The kit
 * verifies Polar's signatures itself, so the binding signs every payload
 * for real (Standard Webhooks HMAC) and the suite covers verification and
 * mapping together. The fake fetch answers the catalog, checkout and portal
 * endpoints.
 */
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createPolarAdapter, type PolarConfig } from "../src/billing/polar.js";
import { WebhookVerificationError } from "../src/billing/types.js";
import { runBillingAdapterContract, type CanonicalEvent } from "./adapter-contract.js";

const SECRET = "polar-test-secret";

function sign(id: string, timestampSeconds: number, body: string): string {
  const digest = createHmac("sha256", SECRET).update(`${id}.${timestampSeconds}.${body}`).digest("base64");
  return `v1,${digest}`;
}

function encodePolar(event: CanonicalEvent): { type: string; data: Record<string, unknown> } {
  switch (event.kind) {
    case "checkoutSubscription":
      return {
        type: "order.paid",
        data: {
          billing_reason: "subscription_create",
          subscription_id: "sub_1",
          customer: { id: event.customerId, external_id: event.uid },
          metadata: { uid: event.uid },
          product: { metadata: { lookup_key: "premium_monthly" } },
        },
      };
    case "checkoutLifetime":
      return {
        type: "order.paid",
        data: {
          id: `order_${event.paymentId ?? "1"}`,
          billing_reason: "purchase",
          subscription_id: null,
          customer: { id: event.customerId, external_id: event.uid },
          metadata: { uid: event.uid },
          product: { metadata: { lookup_key: event.plan } },
        },
      };
    case "subscriptionStatus":
      return {
        type: "subscription.updated",
        data: {
          id: event.subscriptionId ?? "sub_1",
          status: event.status,
          cancel_at_period_end: event.cancelAtPeriodEnd ?? false,
          ...(event.periodEnd !== undefined ? { current_period_end: new Date(event.periodEnd).toISOString() } : {}),
          customer: { id: event.customerId, external_id: event.uid },
          metadata: { uid: event.uid },
          product: { metadata: { lookup_key: event.plan } },
        },
      };
    case "meteredFirstPeriod":
      return {
        type: "order.paid",
        data: {
          billing_reason: "subscription_create",
          subscription_id: "sub_1",
          customer: { id: event.customerId, external_id: event.uid },
          metadata: { uid: event.uid },
          product: {
            metadata: { lookup_key: "premium_metered_monthly", monthly_credits: String(event.monthlyCredits) },
          },
        },
      };
    case "subscriptionDeleted":
      return {
        type: "subscription.revoked",
        data: {
          id: event.subscriptionId ?? "sub_1",
          customer: { external_id: event.uid },
          metadata: { uid: event.uid },
        },
      };
    case "foreignPurchase":
      return {
        type: "order.paid",
        data: {
          id: "order_book",
          billing_reason: "purchase",
          subscription_id: null,
          // Polar keeps one customer per email, so the kit's uid is on this one too.
          customer: { id: "c1", external_id: event.uid },
          metadata: {},
          product: { metadata: {} },
        },
      };
    case "refund":
    case "partialRefund":
      return {
        // Polar sends order.refunded for both; the order status tells them apart.
        type: "order.refunded",
        data: {
          id: `order_${(event.kind === "refund" ? event.paymentId : undefined) ?? "1"}`,
          status: event.kind === "refund" ? "refunded" : "partially_refunded",
          subscription_id: null,
          customer: { external_id: event.uid },
          metadata: { uid: event.uid },
        },
      };
  }
}

const PRODUCTS = [
  {
    id: "prod-monthly",
    recurring_interval: "month",
    metadata: { lookup_key: "premium_monthly" },
    prices: [{ amount_type: "fixed", price_amount: 499, price_currency: "usd", is_archived: false }],
  },
  {
    id: "prod-pack",
    recurring_interval: null,
    metadata: { lookup_key: "credits_500", credits: "500" },
    prices: [{ amount_type: "fixed", price_amount: 999, price_currency: "usd", is_archived: false }],
  },
];

/** The last checkout request body the fake API received. */
let lastCheckout: Record<string, unknown> | null = null;

function fakeFetch(url: string | URL | Request, init?: RequestInit): Promise<Response> {
  const href = String(url);
  if (href.includes("/products/")) {
    return Promise.resolve(Response.json({ items: PRODUCTS }));
  }
  if (href.endsWith("/checkouts/")) {
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    lastCheckout = body;
    return Promise.resolve(
      Response.json({ url: `https://polar.sh/checkout/${String((body["products"] as string[])[0])}` }),
    );
  }
  if (href.endsWith("/customer-sessions/")) {
    return Promise.resolve(Response.json({ customer_portal_url: "https://polar.sh/portal/session" }));
  }
  return Promise.resolve(new Response("not found", { status: 404 }));
}

function makeAdapter(overrides: Partial<PolarConfig> = {}) {
  return createPolarAdapter({
    accessToken: "polar_oat_test",
    webhookSecret: SECRET,
    successUrl: "https://example.com/success",
    portalReturnUrl: "https://example.com/portal",
    trialDays: 0,
    fetchImpl: fakeFetch as typeof fetch,
    timestampToleranceMs: Number.POSITIVE_INFINITY,
    ...overrides,
  });
}

runBillingAdapterContract("polar", () => ({
  adapter: makeAdapter(),
  encode: (event, deliveredAt) => {
    const rawBody = JSON.stringify({ ...encodePolar(event), timestamp: new Date(event.at).toISOString() });
    const timestampSeconds = Math.floor(deliveredAt / 1000);
    return {
      rawBody,
      headers: {
        "webhook-id": event.eventId,
        "webhook-timestamp": String(timestampSeconds),
        "webhook-signature": sign(event.eventId, timestampSeconds, rawBody),
      },
    };
  },
}));

describe("Polar adapter specifics", () => {
  const adapter = makeAdapter();

  it("a product's trial applies only when the deploy offers one, once per account", async () => {
    // A catalog seeded with a trial before BILLING_TRIAL_DAYS went to 0 keeps
    // it on the product; checkout suppresses it.
    await adapter.createCheckout({ uid: "u1", lookupKey: "premium_monthly", trialEligible: true });
    expect(lastCheckout?.["allow_trial"]).toBe(false);

    const withTrial = makeAdapter({ trialDays: 14 });
    await withTrial.createCheckout({ uid: "u1", lookupKey: "premium_monthly", trialEligible: true });
    expect(lastCheckout?.["allow_trial"]).toBe(true);
    await withTrial.createCheckout({ uid: "u1", lookupKey: "premium_monthly", trialEligible: false });
    expect(lastCheckout?.["allow_trial"]).toBe(false);
  });

  it("checkout passes on the buyer's address, or Polar would take the server's country for theirs", async () => {
    await adapter.createCheckout({ uid: "u1", lookupKey: "premium_monthly", ip: "203.0.113.7" });
    expect(lastCheckout?.["customer_ip_address"]).toBe("203.0.113.7");
  });

  it("a tampered payload, or a signed one that is not an event, fails verification", async () => {
    const rawBody = JSON.stringify(encodePolar({ kind: "refund", uid: "u1", eventId: "e1", at: 1_700_000_000_000 }));
    const headers: Record<string, string> = {
      "webhook-id": "e1",
      "webhook-timestamp": "1700000000",
      "webhook-signature": sign("e1", 1_700_000_000, rawBody),
    };
    const tampered = rawBody.replace("u1", "u2");
    await expect(adapter.handleWebhook(tampered, (name) => headers[name.toLowerCase()])).rejects.toThrow(
      /signature verification failed/,
    );
    // A signed payload that is not an event is rejected like a bad signature.
    for (const rawBody of ['{"data":{}}', "not json", "null"]) {
      const headers: Record<string, string> = {
        "webhook-id": "evt-bad",
        "webhook-timestamp": "1700000000",
        "webhook-signature": sign("evt-bad", 1_700_000_000, rawBody),
      };
      await expect(adapter.handleWebhook(rawBody, (name) => headers[name.toLowerCase()])).rejects.toBeInstanceOf(
        WebhookVerificationError,
      );
    }
  });

  it("a whsec_ secret verifies with either key Polar uses: Standard Webhooks or Polar HMAC", async () => {
    // Secrets made since 2026-09-08 sign with the base64 after `whsec_`;
    // older ones with the UTF-8 bytes of the whole string.
    const decodedKey = Buffer.from("extensionstart-standard-webhooks-key");
    const whsec = `whsec_${decodedKey.toString("base64")}`;
    const withWhsec = makeAdapter({ webhookSecret: whsec });
    const rawBody = JSON.stringify(encodePolar({ kind: "refund", uid: "u1", eventId: "e-key", at: 1_700_000_000_000 }));
    const signWith = (key: Buffer | string) =>
      `v1,${createHmac("sha256", key).update(`e-key.1700000000.${rawBody}`).digest("base64")}`;
    for (const key of [decodedKey, whsec]) {
      const headers: Record<string, string> = {
        "webhook-id": "e-key",
        "webhook-timestamp": "1700000000",
        "webhook-signature": signWith(key),
      };
      await expect(withWhsec.handleWebhook(rawBody, (name) => headers[name.toLowerCase()])).resolves.toBeDefined();
    }
    const wrong: Record<string, string> = {
      "webhook-id": "e-key",
      "webhook-timestamp": "1700000000",
      "webhook-signature": signWith("some-other-secret"),
    };
    await expect(withWhsec.handleWebhook(rawBody, (name) => wrong[name.toLowerCase()])).rejects.toThrow(
      /signature verification failed/,
    );
  });

  it("credit-pack purchase grants from product metadata, never client input", async () => {
    const rawBody = JSON.stringify({
      type: "order.paid",
      data: {
        billing_reason: "purchase",
        subscription_id: null,
        customer: { id: "c9", external_id: "u9" },
        metadata: { uid: "u9" },
        product: { metadata: { lookup_key: "credits_500", credits: "500" } },
      },
    });
    const headers: Record<string, string> = {
      "webhook-id": "evt-credits",
      "webhook-timestamp": "1700000000",
      "webhook-signature": sign("evt-credits", 1_700_000_000, rawBody),
    };
    const result = await adapter.handleWebhook(rawBody, (name) => headers[name.toLowerCase()]);
    expect(result.deltas).toEqual([
      {
        uid: "u9",
        occurredAt: 1_700_000_000_000,
        customerId: "c9",
        credits: { grant: 500 },
      },
    ]);
  });

  it("a cycle order resets the allowance to the current plan's; a plan change order resets nothing", async () => {
    const order = async (billingReason: string, product: Record<string, string>) => {
      const rawBody = JSON.stringify({
        type: "order.paid",
        data: {
          billing_reason: billingReason,
          subscription_id: "sub_1",
          // Polar has one customer per email, which an earlier account may have named.
          customer: { external_id: "u-earlier" },
          // The metadata of the first checkout stays on the subscription.
          metadata: { uid: "u3", monthly_credits: "1000" },
          product: { metadata: product },
        },
      });
      const headers: Record<string, string> = {
        "webhook-id": "evt-order",
        "webhook-timestamp": "1700000000",
        "webhook-signature": sign("evt-order", 1_700_000_000, rawBody),
      };
      return (await adapter.handleWebhook(rawBody, (name) => headers[name.toLowerCase()])).deltas;
    };
    const metered = { lookup_key: "metered_monthly", monthly_credits: "1000" };
    expect((await order("subscription_cycle", metered))[0]).toMatchObject({
      uid: "u3",
      credits: { setAllowance: 1000 },
    });
    // A plan change order (subscription_update) opens no period: no allowance reset.
    expect(await order("subscription_update", metered)).toEqual([]);
    // The customer moved to a plan without credits in Polar's portal.
    expect(await order("subscription_cycle", { lookup_key: "premium_monthly" })).toEqual([]);
  });

  it("a move to a product the kit does not sell ends the plan", async () => {
    const statusOn = async (product: Record<string, string>) => {
      const rawBody = JSON.stringify({
        type: "subscription.updated",
        data: { id: "sub_1", status: "active", metadata: { uid: "u3" }, product: { metadata: product } },
      });
      const headers: Record<string, string> = {
        "webhook-id": "evt-move",
        "webhook-timestamp": "1700000000",
        "webhook-signature": sign("evt-move", 1_700_000_000, rawBody),
      };
      const { deltas } = await adapter.handleWebhook(rawBody, (name) => headers[name.toLowerCase()]);
      return deltas[0]?.purchase?.status;
    };
    expect(await statusOn({ lookup_key: "premium_yearly" })).toBe("active");
    expect(await statusOn({})).toBe("canceled");
  });
});

describe("Polar adapter catalog", () => {
  it("the seed calls the API version the adapter calls", async () => {
    let version: string | null = null;
    const adapter = makeAdapter({
      fetchImpl: (url, init) => {
        version = new Headers(init?.headers).get("Polar-Version");
        return fakeFetch(url, init);
      },
    });
    await adapter.listPrices();
    const seed = readFileSync(new URL("../../payments/polar/seed-products.mjs", import.meta.url), "utf8");
    expect(seed).toContain(`"Polar-Version": "${version}"`);
  });

  it("reads every page of the catalog, for the price list and for checkout", async () => {
    const requested: string[] = [];
    const pagedFetch: typeof fakeFetch = (url, init) => {
      const href = String(url);
      if (!href.includes("/products/?")) return fakeFetch(url, init);
      requested.push(href);
      const page = Number(new URL(href).searchParams.get("page") ?? "1");
      return Promise.resolve(
        Response.json({ items: [PRODUCTS[page - 1]], pagination: { total_count: 2, max_page: 2 } }),
      );
    };
    const adapter = makeAdapter({ fetchImpl: pagedFetch as typeof fetch });
    expect((await adapter.listPrices()).map((price) => price.lookupKey)).toEqual(["premium_monthly", "credits_500"]);
    expect(requested).toHaveLength(2);
    // The pack lives on page 2.
    await expect(adapter.createCheckout({ uid: "u1", lookupKey: "credits_500" })).resolves.toEqual({
      url: "https://polar.sh/checkout/prod-pack",
    });
  });
});
