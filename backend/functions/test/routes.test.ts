/**
 * The API both backends serve (src/routes.ts), run once against fake ports:
 * every route's auth, billing switch, validation, status codes and bodies.
 * What each backend plugs into the ports is tested where it lives: the
 * Supabase function's Postgres wiring in backend/supabase/tests, the billing
 * core in this package's other suites.
 */
import { describe, expect, it, vi } from "vitest";
import { consumeFromDoc, consumeLedgerId } from "../src/billing/credits.js";
import {
  AlreadySubscribedError,
  DEFAULT_ENTITLEMENTS,
  hydrateDoc,
  NoBillingAccountError,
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

const BILLING_ROUTES: Array<[string, string]> = [
  ["POST", "/billing/checkout"],
  ["GET", "/billing/prices"],
  ["POST", "/billing/portal"],
  ["POST", "/billing/webhook"],
  ["POST", "/credits/consume"],
  ["GET", "/credits/balance"],
];

describe("createApi", () => {
  it("answers /health, with CORS open to extension origins", async () => {
    const { call } = setup();
    const response = await call("GET", "/health", { headers: { Origin: "chrome-extension://abcdef" } });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    expect(response.headers.get("Access-Control-Allow-Origin")).toBe("*");
  });

  it("mounts every route under the base path the platform serves the function at", async () => {
    const { ports } = setup();
    const mounted = createApi(ports, "/api");
    expect((await mounted.request("/api/health")).status).toBe(200);
    expect((await mounted.request("/api/credits/balance")).status).toBe(401);
    expect((await mounted.request("/health")).status).toBe(404);
  });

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

  it("with billing disabled, answers 501 on the billing routes and serves the rest", async () => {
    const { call, createAdapter, revoked } = setup({}, { billingDisabled: true });
    for (const [method, path] of BILLING_ROUTES) {
      const response = await call(method, path, { auth: U1, body: {} });
      expect(response.status, `${method} ${path}`).toBe(501);
      expect(await response.json()).toEqual({ error: "billing disabled" });
    }
    // Before auth too: a dropped-billing deploy answers the same to anyone.
    expect((await call("POST", "/billing/checkout")).status).toBe(501);
    expect(createAdapter).not.toHaveBeenCalled();

    expect((await call("GET", "/health")).status).toBe(200);
    expect((await call("POST", "/gate/events", { auth: U1, body: { events: [] } })).status).toBe(200);
    expect((await call("POST", "/auth/revoke", { auth: U1 })).status).toBe(200);
    expect(revoked).toEqual([["u1", "token-u1"]]);
  });

  it("builds the payment adapter on the first billing request, once", async () => {
    const { call, createAdapter } = setup();
    expect(createAdapter).not.toHaveBeenCalled();
    await call("GET", "/billing/prices");
    await call("POST", "/billing/checkout", { auth: U1, body: { lookupKey: "premium_monthly" } });
    expect(createAdapter).toHaveBeenCalledTimes(1);
  });
});

describe("POST /billing/checkout", () => {
  it("decides the trial, the existing plan and the known customer on the server", async () => {
    const { call, seed, checkouts } = setup();
    seed("u1", { trialUsed: true, status: "active", paid: true, customerId: "cus_1" });

    const response = await call("POST", "/billing/checkout", { auth: U1, body: { lookupKey: "premium_monthly" } });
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
        customerId: "cus_1",
      },
      // No email and no customer: neither key is sent at all.
      { uid: "u2", lookupKey: "premium_yearly", trialEligible: true, hasPaidPlan: false },
    ]);
  });

  it("answers 400 without a lookup key", async () => {
    const { call, checkouts } = setup();
    for (const body of [undefined, "not json", {}, { lookupKey: "" }, { lookupKey: 42 }]) {
      const response = await call("POST", "/billing/checkout", { auth: U1, body });
      expect(response.status, JSON.stringify(body)).toBe(400);
      expect(await response.json()).toEqual({ error: "lookupKey required" });
    }
    expect(checkouts).toEqual([]);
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

  it("answers any other failure with a stable 500 and logs its cause", async () => {
    const cause = new Error("provider down");
    const { call, errors } = setup({ createCheckout: () => Promise.reject(cause) });
    const response = await call("POST", "/billing/checkout", { auth: U1, body: { lookupKey: "premium" } });
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: "internal" });
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain(cause);
  });
});

describe("GET /billing/prices", () => {
  it("is public and cacheable", async () => {
    const { call } = setup();
    const response = await call("GET", "/billing/prices");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ prices: [PRICE] });
    expect(response.headers.get("Cache-Control")).toBe("public, max-age=300");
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

  it("answers 409 while the provider has no billing account for the user", async () => {
    const { call } = setup({ openPortal: () => Promise.reject(new NoBillingAccountError()) });
    const response = await call("POST", "/billing/portal", { auth: U2 });
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "no billing account" });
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

describe("GET /credits/balance", () => {
  it("reads the entitlement doc; both null when credits are not in use", async () => {
    const { call, seed } = setup();
    seed("u1", { creditsRemaining: 7, creditsAllowance: 10 });
    expect(await (await call("GET", "/credits/balance", { auth: U1 })).json()).toEqual({ balance: 7, allowance: 10 });
    expect(await (await call("GET", "/credits/balance", { auth: U2 })).json()).toEqual({
      balance: null,
      allowance: null,
    });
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

  it("counts 0 and records nothing for an empty or malformed batch", async () => {
    const { call, usage } = setup();
    for (const body of [undefined, "not json", { events: [] }, { events: "nope" }]) {
      const response = await call("POST", "/gate/events", { auth: U1, body });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ counted: 0 });
    }
    expect(usage).toEqual([]);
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
  it("answers 400 to an event that does not verify, and marks nothing processed", async () => {
    const { call, processed, warnings, errors } = setup();
    const response = await call("POST", "/billing/webhook", { body: { id: "evt_1" } });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "invalid signature" });
    expect(processed.size).toBe(0);
    expect(warnings).toHaveLength(1);
    expect(errors).toEqual([]);
  });

  it("answers 400 when the platform kept no raw body to verify", async () => {
    const { call, createAdapter } = setup({}, { readRawBody: async () => undefined });
    const response = await call("POST", "/billing/webhook", { body: { id: "evt_1" } });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "missing body" });
    expect(createAdapter).not.toHaveBeenCalled();
  });

  it("applies a verified event: the entitlement, the claim, the dedupe marker", async () => {
    const received: Array<[string | Uint8Array, string | undefined]> = [];
    const { call, docs, claims, processed } = setup({
      handleWebhook: async (rawBody, headers) => {
        received.push([rawBody, headers("stripe-signature")]);
        return { eventId: "evt_1", deltas: [{ uid: "u1", occurredAt: 1, patch: { status: "active" } }] };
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
