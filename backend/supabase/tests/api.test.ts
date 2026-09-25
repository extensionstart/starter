/**
 * The Supabase stack's own code, through the routes it serves: app.ts's
 * wiring of the routes' ports (token check, credit spend, usage RPC, global
 * sign-out, the return pages) and the Postgres store (store.ts), against
 * the in-memory client. The shared routes (core/routes.ts) and the billing
 * core are tested where they are written, in backend/functions.
 *
 * Run: DENO_NO_PACKAGE_JSON=1 deno test backend/supabase/tests
 */
import assert from "node:assert/strict";
import { createApp } from "../functions/api/app.ts";
import {
  type BillingAdapter,
  type CheckoutInput,
  DEFAULT_ENTITLEMENTS,
  WebhookVerificationError,
} from "../functions/api/core/types.ts";
import { createSupabaseClaimsWriter, createSupabaseEntitlementStore } from "../functions/api/store.ts";
import { FakeSupabase } from "./fake-supabase.ts";

const ENV: Record<string, string> = { SUPABASE_URL: "https://ref.supabase.co" };

/** A payment adapter that records checkout calls and never reaches a provider. */
function fakeAdapter(overrides: Partial<BillingAdapter> = {}) {
  const checkouts: CheckoutInput[] = [];
  const adapter: BillingAdapter = {
    createCheckout: (input) => {
      checkouts.push(input);
      return Promise.resolve({ url: "https://pay.example/session" });
    },
    openPortal: () => Promise.resolve({ url: "https://pay.example/portal" }),
    listPrices: () => Promise.resolve([]),
    handleWebhook: () => Promise.reject(new Error("not used")),
    ...overrides,
  };
  return { adapter, checkouts };
}

function setup(env: Record<string, string> = {}, overrides: Partial<BillingAdapter> = {}) {
  const db = new FakeSupabase();
  const { adapter, checkouts } = fakeAdapter(overrides);
  const app = createApp({ supabase: db.asClient(), env: (name) => ({ ...ENV, ...env })[name], adapter });
  const call = (method: string, path: string, init: { auth?: string; body?: unknown } = {}) =>
    app.request(`/api${path}`, {
      method,
      headers: {
        "Content-Type": "application/json",
        ...(init.auth !== undefined ? { Authorization: init.auth } : {}),
      },
      ...(init.body !== undefined && method !== "GET" ? { body: JSON.stringify(init.body) } : {}),
    });
  return { db, call, checkouts };
}

const USER_ROUTES: Array<[string, string]> = [
  ["POST", "/billing/checkout"],
  ["POST", "/billing/portal"],
  ["POST", "/credits/consume"],
  ["GET", "/credits/balance"],
  ["POST", "/gate/events"],
  ["POST", "/auth/revoke"],
];

Deno.test("the routes that act for a user answer 401 without a valid Supabase token", async () => {
  const { call } = setup();
  for (const [method, path] of USER_ROUTES) {
    for (const auth of [undefined, "Bearer not-a-session", "token-without-scheme"]) {
      const response = await call(method, path, { auth, body: {} });
      assert.equal(response.status, 401, `${method} ${path} with ${auth ?? "no header"}`);
    }
  }
});

Deno.test("BILLING_DISABLED turns off the billing routes and nothing else", async () => {
  const { db, call } = setup({ BILLING_DISABLED: "true" });
  const auth = db.signIn({ id: "u1" });
  for (const [method, path] of [
    ["POST", "/billing/checkout"],
    ["GET", "/billing/prices"],
    ["POST", "/billing/portal"],
    ["POST", "/billing/webhook"],
    ["POST", "/credits/consume"],
    ["GET", "/credits/balance"],
  ]) {
    assert.equal((await call(method, path, { auth, body: {} })).status, 501, `${method} ${path}`);
  }
  assert.equal((await call("GET", "/health")).status, 200);
  assert.equal((await call("POST", "/gate/events", { auth, body: { events: [] } })).status, 200);
});

Deno.test("a bad PAYMENT_PROVIDER or BILLING_TRIAL_DAYS stops the function at start, not at the first checkout", () => {
  for (const [name, value] of [
    ["PAYMENT_PROVIDER", "strpe"],
    ["BILLING_TRIAL_DAYS", "7.5"],
  ]) {
    const env = (key: string) => (key === name ? value : undefined);
    assert.throws(() => createApp({ supabase: new FakeSupabase().asClient(), env }), new RegExp(name));
  }
});

Deno.test("the return pages are served uncached; any other name is a 404, prototype keys included", async () => {
  const { call } = setup();
  for (const page of ["success", "cancel", "portal"]) {
    const response = await call("GET", `/return/${page}`);
    assert.equal(response.status, 200, page);
    assert.equal(response.headers.get("Cache-Control"), "no-store");
    assert.match(response.headers.get("Content-Type") ?? "", /text\/html/);
  }
  for (const page of ["constructor", "__proto__", "toString", "missing"]) {
    assert.equal((await call("GET", `/return/${page}`)).status, 404, page);
  }
});

Deno.test("checkout decides trial, plan, and customer on the server and never sends an empty email", async () => {
  const { db, call, checkouts } = setup();
  // An anonymous Supabase user carries email "" rather than no email.
  const auth = db.signIn({ id: "u1", email: "" });
  db.seed("u1", { trialUsed: true, status: "active", paid: true, customerId: "cus_1" });

  const response = await call("POST", "/billing/checkout", { auth, body: { lookupKey: "premium_monthly" } });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { url: "https://pay.example/session" });
  assert.deepEqual(checkouts, [
    { uid: "u1", lookupKey: "premium_monthly", trialEligible: false, hasPaidPlan: true, customerId: "cus_1" },
  ]);

  const fresh = db.signIn({ id: "u2", email: "a@example.com" });
  await call("POST", "/billing/checkout", { auth: fresh, body: { lookupKey: "premium_monthly" } });
  assert.deepEqual(checkouts[1], {
    uid: "u2",
    lookupKey: "premium_monthly",
    trialEligible: true,
    hasPaidPlan: false,
    email: "a@example.com",
  });
});

Deno.test("credits/consume spends once per idempotency key; a retry replays the recorded balance", async () => {
  const { db, call } = setup();
  const auth = db.signIn({ id: "u1" });
  db.seed("u1", { creditsRemaining: 5, creditsAllowance: 5 });
  const body = { feature: "summarize", amount: 2, idempotencyKey: "key-00000001" };

  for (let attempt = 0; attempt < 2; attempt += 1) {
    const response = await call("POST", "/credits/consume", { auth, body });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true, balance: 3, allowance: 5 });
  }
  assert.equal(db.customers.get("u1")?.doc.creditsRemaining, 3);
  assert.equal(db.ledger.size, 1);

  const next = await call("POST", "/credits/consume", { auth, body: { ...body, idempotencyKey: "key-00000002" } });
  assert.equal((await next.json()).balance, 1);
  assert.equal((await call("POST", "/credits/consume", { auth, body: { feature: "x" } })).status, 400);
});

Deno.test("credits/consume answers 402 on a short balance, and for an account that never bought credits", async () => {
  const { db, call } = setup();
  const auth = db.signIn({ id: "u1" });
  db.seed("u1", { creditsRemaining: 1, creditsAllowance: 5 });
  const short = await call("POST", "/credits/consume", {
    auth,
    body: { feature: "summarize", amount: 2, idempotencyKey: "key-00000001" },
  });
  assert.equal(short.status, 402);
  assert.deepEqual(await short.json(), { error: "insufficient_credits", balance: 1, allowance: 5 });
  assert.equal(db.customers.get("u1")?.doc.creditsRemaining, 1, "nothing spent");

  const never = await call("POST", "/credits/consume", {
    auth: db.signIn({ id: "u2" }),
    body: { feature: "summarize", idempotencyKey: "key-00000002" },
  });
  assert.equal(never.status, 402);
  assert.equal((await never.json()).balance, 0);
});

Deno.test("credits/consume reads again when a webhook grant lands between its read and its write", async () => {
  const { db, call } = setup();
  const auth = db.signIn({ id: "u1" });
  db.seed("u1", { creditsRemaining: 5, packCreditsRemaining: 0 });
  let raced = false;
  db.beforeRpc = (name) => {
    if (name !== "apply_customer_txn" || raced) return;
    raced = true; // a 10-credit pack lands first
    db.landConcurrentWrite("u1", (doc) => ({ ...doc, creditsRemaining: 15, packCreditsRemaining: 10 }));
  };

  const response = await call("POST", "/credits/consume", {
    auth,
    body: { feature: "summarize", amount: 2, idempotencyKey: "key-00000001" },
  });
  assert.equal((await response.json()).balance, 13, "the grant is kept, not overwritten by the stale read");
  assert.equal(db.customers.get("u1")?.doc.creditsRemaining, 13);
});

Deno.test("the store's webhook write: skips a duplicate event, reads again on a conflict", async () => {
  const db = new FakeSupabase();
  const store = createSupabaseEntitlementStore(db.asClient());
  db.seed("u1", { creditsRemaining: 5 });
  const grant = (amount: number) => [
    {
      uid: "u1",
      mutate: (doc: typeof DEFAULT_ENTITLEMENTS | null) => ({
        ...(doc ?? DEFAULT_ENTITLEMENTS),
        creditsRemaining: (doc?.creditsRemaining ?? 0) + amount,
      }),
    },
  ];

  let raced = false;
  db.beforeRpc = (name) => {
    if (name !== "apply_webhook_event" || raced) return;
    raced = true; // a consume lands first
    db.landConcurrentWrite("u1", (doc) => ({ ...doc, creditsRemaining: 4 }));
  };
  const written = await store.applyEvent("evt_1", grant(10));
  assert.equal(written?.[0]?.doc.creditsRemaining, 14);
  assert.equal(await store.applyEvent("evt_1", grant(10)), null, "a redelivered event writes nothing");
  assert.equal(db.customers.get("u1")?.doc.creditsRemaining, 14);
  assert.equal(db.billingEvents.has("evt_1"), true);

  const created = await store.applyEvent("evt_2", [
    { uid: "new", mutate: () => ({ ...DEFAULT_ENTITLEMENTS, paid: true }) },
  ]);
  assert.equal(created?.[0]?.doc.paid, true, "rev 0 inserts the first row");

  assert.deepEqual(await store.applyEvent("evt_3", []), [], "an event with no writes is still recorded");
  assert.equal(await store.applyEvent("evt_3", []), null);
});

Deno.test("the claims writer sets paid and keeps the rest of app_metadata", async () => {
  const db = new FakeSupabase();
  db.signIn({ id: "u1", app_metadata: { provider: "google" } });
  await createSupabaseClaimsWriter(db.asClient()).setPaid("u1", true);
  assert.deepEqual(db.users.get("token-u1")?.app_metadata, { provider: "google", paid: true });
});

Deno.test("auth/revoke signs the user out everywhere; the webhook answers 400 to a bad signature", async () => {
  const { db, call } = setup(
    {},
    { handleWebhook: () => Promise.reject(new WebhookVerificationError("No signatures found")) },
  );
  const auth = db.signIn({ id: "u1" });
  assert.equal((await call("POST", "/auth/revoke", { auth })).status, 200);
  assert.deepEqual(db.signOuts, [["token-u1", "global"]]);

  const webhook = await call("POST", "/billing/webhook", { body: { id: "evt_1" } });
  assert.equal(webhook.status, 400);
  assert.equal(db.billingEvents.size, 0, "an unverified event is never marked processed");
});
