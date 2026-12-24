/**
 * The API every backend stack serves (src/routes.ts), run once against fake
 * ports: every route's auth, and what the server decides for the caller
 * (trial, customer, credits, webhook outcomes). What each stack plugs into
 * the ports is tested with that stack's backend, and the billing core in
 * this package's other suites.
 */
import { describe, expect, it, vi } from "vitest";
import { consumeFromDoc, consumeLedgerId } from "../src/billing/credits.js";
import {
  AlreadySubscribedError,
  DEFAULT_ENTITLEMENTS,
  hydrateDoc,
  PriceUnavailableError,
  WebhookVerificationError,
  type BillingAdapter,
  type CatalogPrice,
  type CheckoutInput,
  type EntitlementDoc,
  type PortalInput,
} from "../src/billing/types.js";
import type { UsageIncrements } from "../src/gate-events.js";
import { createApi, type ApiPorts, type Caller, type ConsumeResult } from "../src/routes.js";
import { memoryPorts } from "./fakes.js";

/** Bearer tokens the fake verifier accepts: u1 has an email, u2 (anonymous) has none. */
const CALLERS: Record<string, Caller> = {
  "token-u1": { uid: "u1", email: "a@example.com" },
  "token-u2": { uid: "u2" },
};
const U1 = "Bearer token-u1";
const U2 = "Bearer token-u2";

const PRICE: CatalogPrice = {
  lookupKey: "premium_monthly",
  amount: 900,
  currency: "usd",
  interval: "month",
  intervalCount: 1,
  credits: null,
  monthlyCredits: null,
};

function setup(adapterOverrides: Partial<BillingAdapter> = {}, portOverrides: Partial<ApiPorts> = {}) {
  const { store, claims: claimsWriter, docs, processed, claimWrites: claims } = memoryPorts();
  const ledger = new Map<string, ConsumeResult>();
  const usage: Array<[string, UsageIncrements]> = [];
  const revoked: Array<[string, string]> = [];
  const warnings: unknown[][] = [];
  const errors: unknown[][] = [];
  const checkouts: CheckoutInput[] = [];
  const portals: PortalInput[] = [];

  const adapter: BillingAdapter = {
    createCheckout: async (input) => {
      checkouts.push(input);
      return { url: "https://pay.example/checkout" };
    },
    openPortal: async (input) => {
      portals.push(input);
      return { url: "https://pay.example/portal" };
    },
    listPrices: async () => [PRICE],
    handleWebhook: () => Promise.reject(new WebhookVerificationError("no signature")),
    ...adapterOverrides,
  };
  const createAdapter = vi.fn(() => adapter);

  const ports: ApiPorts = {
    billingDisabled: false,
    createAdapter,
    readJson: (c) => c.req.json().catch(() => undefined),
    readRawBody: (c) => c.req.text(),
    verifyToken: async (token) => CALLERS[token] ?? null,
    store,
    claims: claimsWriter,
    // Both backends write the spend and its ledger entry together; the key
    // decides whether a request spends or replays.
    consumeCredits: async (uid, request) => {
      const key = `${uid}/${consumeLedgerId(request.idempotencyKey)}`;
      const recorded = ledger.get(key);
      if (recorded !== undefined) return recorded;
      const doc = docs.get(uid) ?? DEFAULT_ENTITLEMENTS;
      const outcome = consumeFromDoc(doc, request.amount);
      if (!outcome.ok) return { ok: false, balance: outcome.balance, allowance: doc.creditsAllowance };
      docs.set(uid, outcome.doc);
      const result = { ok: true, balance: outcome.doc.creditsRemaining, allowance: outcome.doc.creditsAllowance };
      ledger.set(key, result);
      return result;
    },
    recordUsage: async (uid, increments) => void usage.push([uid, increments]),
    revokeSessions: async (uid, token) => void revoked.push([uid, token]),
    log: { warn: (...args) => void warnings.push(args), error: (...args) => void errors.push(args) },
    ...portOverrides,
  };

  const app = createApi(ports);
  const call = (
    method: string,
    path: string,
    init: { auth?: string | undefined; body?: unknown; headers?: Record<string, string> } = {},
  ) =>
    app.request(path, {
      method,
      headers: {
        "Content-Type": "application/json",
        ...(init.auth !== undefined ? { Authorization: init.auth } : {}),
        ...init.headers,
      },
      ...(init.body !== undefined && method !== "GET"
        ? { body: typeof init.body === "string" ? init.body : JSON.stringify(init.body) }
        : {}),
    });
  const seed = (uid: string, doc: Partial<EntitlementDoc>) => docs.set(uid, hydrateDoc(doc));

  return {
    ports,
    call,
    seed,
    docs,
    processed,
    ledger,
    claims,
    usage,
    revoked,
    warnings,
    errors,
    checkouts,
    portals,
    createAdapter,
  };
}

const USER_ROUTES: Array<[string, string]> = [
  ["POST", "/billing/checkout"],
  ["POST", "/billing/portal"],
  ["POST", "/credits/consume"],
  ["GET", "/credits/balance"],
  ["POST", "/gate/events"],
  ["POST", "/auth/revoke"],
];

describe("createApi", () => {
  it("answers 401 on every route that acts for a user, without a bearer token that verifies", async () => {
    const { call, checkouts, usage, revoked } = setup();
    for (const [method, path] of USER_ROUTES) {
      for (const auth of [undefined, "token-u1", "Bearer forged", "Bearer ", "Basic token-u1"]) {
        const response = await call(method, path, { auth, body: {} });
        expect(response.status, `${method} ${path} with ${auth ?? "no header"}`).toBe(401);
        expect(await response.json()).toEqual({ error: "unauthenticated" });
      }
    }
    expect([checkouts, usage, revoked]).toEqual([[], [], []]);
  });
});

describe("POST /billing/checkout", () => {
  it("decides the trial, the existing plan and the known customer on the server", async () => {
    const { call, seed, checkouts } = setup();
    seed("u1", { trialUsed: true, status: "active", paid: true, customerId: "cus_1" });

    const response = await call("POST", "/billing/checkout", {
      auth: U1,
      body: { lookupKey: "premium_monthly" },
      headers: { "X-Forwarded-For": "203.0.113.7, 10.0.0.1" },
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ url: "https://pay.example/checkout" });

    await call("POST", "/billing/checkout", { auth: U2, body: { lookupKey: "premium_yearly" } });
    expect(checkouts).toEqual([
      {
        uid: "u1",
        lookupKey: "premium_monthly",
        trialEligible: false,
        hasPaidPlan: true,
        email: "a@example.com",
        ip: "203.0.113.7",
        customerId: "cus_1",
      },
      // No email, no address and no customer: none of the keys is sent at all.
      { uid: "u2", lookupKey: "premium_yearly", trialEligible: true, hasPaidPlan: false },
    ]);
  });

  it("answers 409 to a second subscription and to a plan with nothing purchasable behind it", async () => {
    const subscribed = setup({ createCheckout: () => Promise.reject(new AlreadySubscribedError()) });
    const second = await subscribed.call("POST", "/billing/checkout", { auth: U1, body: { lookupKey: "premium" } });
    expect(second.status).toBe(409);
    expect(await second.json()).toEqual({ error: "already subscribed" });

    const archived = setup({ createCheckout: () => Promise.reject(new PriceUnavailableError("gone")) });
    const gone = await archived.call("POST", "/billing/checkout", { auth: U1, body: { lookupKey: "gone" } });
    expect(gone.status).toBe(409);
    expect(await gone.json()).toEqual({ error: "plan unavailable" });
    expect(archived.warnings).toHaveLength(1);
    expect(archived.errors).toEqual([]);
  });
});

describe("POST /billing/portal", () => {
  it("opens the portal for the recorded customer, or for none yet", async () => {
    const { call, seed, portals } = setup();
    seed("u1", { customerId: "cus_1" });
    const response = await call("POST", "/billing/portal", { auth: U1 });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ url: "https://pay.example/portal" });
    await call("POST", "/billing/portal", { auth: U2 });
    expect(portals).toEqual([
      { uid: "u1", customerId: "cus_1" },
      { uid: "u2", customerId: null },
    ]);
  });
});

describe("POST /credits/consume", () => {
  const spend = { feature: "summarize", amount: 2, idempotencyKey: "key-00000001" };

  it("spends once per idempotency key; a retry replays the recorded balance", async () => {
    const { call, seed, docs } = setup();
    seed("u1", { creditsRemaining: 5, creditsAllowance: 5 });
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const response = await call("POST", "/credits/consume", { auth: U1, body: spend });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ ok: true, balance: 3, allowance: 5 });
    }
    expect(docs.get("u1")?.creditsRemaining).toBe(3);

    const next = await call("POST", "/credits/consume", {
      auth: U1,
      body: { ...spend, idempotencyKey: "key-00000002" },
    });
    expect(await next.json()).toEqual({ ok: true, balance: 1, allowance: 5 });
  });

  it("answers 402 with the balance when it is short, and for an account that never bought credits", async () => {
    const { call, seed, docs } = setup();
    seed("u1", { creditsRemaining: 1, creditsAllowance: 5 });
    const short = await call("POST", "/credits/consume", { auth: U1, body: spend });
    expect(short.status).toBe(402);
    expect(await short.json()).toEqual({ error: "insufficient_credits", balance: 1, allowance: 5 });
    expect(docs.get("u1")?.creditsRemaining).toBe(1);

    const never = await call("POST", "/credits/consume", { auth: U2, body: { ...spend, amount: 1 } });
    expect(never.status).toBe(402);
    expect(await never.json()).toEqual({ error: "insufficient_credits", balance: 0, allowance: null });
  });

  it("answers 400 to a malformed request and spends nothing", async () => {
    const { call, seed, ledger } = setup();
    seed("u1", { creditsRemaining: 5 });
    for (const body of [
      undefined,
      { feature: "summarize" },
      { ...spend, idempotencyKey: "short" },
      { ...spend, amount: 0 },
      { ...spend, feature: "" },
    ]) {
      const response = await call("POST", "/credits/consume", { auth: U1, body });
      expect(response.status, JSON.stringify(body)).toBe(400);
      expect(await response.json()).toEqual({ error: "invalid body" });
    }
    expect(ledger.size).toBe(0);
  });
});

describe("POST /gate/events", () => {
  it("records one aggregated batch per request", async () => {
    const { call, usage } = setup();
    const response = await call("POST", "/gate/events", {
      auth: U1,
      body: {
        events: [
          { type: "action", name: "export", at: 10 },
          { type: "action", name: "export", at: 30 },
          { type: "session", name: "session", at: 20 },
          { type: "bogus", name: "dropped", at: 40 },
        ],
      },
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ counted: 3 });
    expect(usage).toEqual([["u1", { counts: { "actions.export": 2 }, sessions: 1, lastEventAt: 30 }]]);
  });
});

describe("POST /auth/revoke", () => {
  it("ends the caller's sessions everywhere, with the token that asked", async () => {
    const { call, revoked } = setup();
    const response = await call("POST", "/auth/revoke", { auth: U2 });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    expect(revoked).toEqual([["u2", "token-u2"]]);
  });
});

describe("POST /billing/webhook", () => {
  it("answers 400 to an event that does not verify, or with no raw body to verify, and marks nothing processed", async () => {
    const { call, processed, warnings, errors } = setup();
    const response = await call("POST", "/billing/webhook", { body: { id: "evt_1" } });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "invalid signature" });
    expect(processed.size).toBe(0);
    expect(warnings).toHaveLength(1);
    expect(errors).toEqual([]);

    const unread = setup({}, { readRawBody: async () => undefined });
    const missing = await unread.call("POST", "/billing/webhook", { body: { id: "evt_1" } });
    expect(missing.status).toBe(400);
    expect(await missing.json()).toEqual({ error: "missing body" });
    expect(unread.createAdapter).not.toHaveBeenCalled();
  });

  it("applies a verified event: the entitlement, the claim, the dedupe marker", async () => {
    const received: Array<[string | Uint8Array, string | undefined]> = [];
    const { call, docs, claims, processed } = setup({
      handleWebhook: async (rawBody, headers) => {
        received.push([rawBody, headers("stripe-signature")]);
        const purchase = {
          id: "sub_1",
          status: "active" as const,
          plan: "premium_monthly",
          currentPeriodEnd: null,
          cancelAtPeriodEnd: false,
        };
        return { eventId: "evt_1", deltas: [{ uid: "u1", occurredAt: 1, purchase }] };
      },
    });
    const body = '{"id":"evt_1"}';
    const response = await call("POST", "/billing/webhook", { body, headers: { "Stripe-Signature": "t=1,v1=abc" } });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ outcome: "applied", uids: ["u1"] });
    expect(received).toEqual([[body, "t=1,v1=abc"]]);
    expect(docs.get("u1")?.paid).toBe(true);
    expect(claims).toEqual([["u1", true]]);
    expect(processed.has("evt_1")).toBe(true);
  });

  it("answers 500 when the adapter fails for any other reason, so the provider retries", async () => {
    const { call, processed, errors } = setup({ handleWebhook: () => Promise.reject(new Error("provider down")) });
    const response = await call("POST", "/billing/webhook", { body: { id: "evt_1" } });
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: "internal" });
    expect(processed.size).toBe(0);
    expect(errors).toHaveLength(1);
  });
});
