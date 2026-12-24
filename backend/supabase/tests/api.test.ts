/**
 * The Supabase stack's own code, through the routes it serves: app.ts's
 * wiring of the routes' ports (token check, credit spend, usage RPC, global
 * sign-out, the return pages), the Postgres store (store.ts) and the
 * migrations, on a Postgres that runs in memory. The shared routes
 * (core/routes.ts) and the billing core are tested where they are written,
 * in backend/functions.
 *
 * Run: DENO_NO_PACKAGE_JSON=1 deno test --allow-read backend/supabase/tests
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

async function setup(env: Record<string, string> = {}, overrides: Partial<BillingAdapter> = {}) {
  const db = await FakeSupabase.start();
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
  const { call } = await setup();
  for (const [method, path] of USER_ROUTES) {
    for (const auth of [undefined, "Bearer not-a-session", "token-without-scheme"]) {
      const response = await call(method, path, { auth, body: {} });
      assert.equal(response.status, 401, `${method} ${path} with ${auth ?? "no header"}`);
    }
  }
});

Deno.test(
  "a bad PAYMENT_PROVIDER or BILLING_TRIAL_DAYS stops the function at start, not at the first checkout",
  async () => {
    const supabase = (await FakeSupabase.start()).asClient();
    for (const [name, value] of [
      ["PAYMENT_PROVIDER", "strpe"],
      ["BILLING_TRIAL_DAYS", "7.5"],
    ]) {
      const env = (key: string) => (key === name ? value : undefined);
      assert.throws(() => createApp({ supabase, env }), new RegExp(name));
    }
  },
);

Deno.test("the return pages are served uncached; any other name is a 404, prototype keys included", async () => {
  const { call } = await setup();
  for (const page of ["success", "cancel", "portal", "confirmed"]) {
    const response = await call("GET", `/return/${page}`);
    assert.equal(response.status, 200, page);
    assert.equal(response.headers.get("Cache-Control"), "no-store");
    // Supabase would show HTML as source.
    assert.match(response.headers.get("Content-Type") ?? "", /text\/plain/);
  }
  for (const page of ["constructor", "__proto__", "toString", "missing"]) {
    assert.equal((await call("GET", `/return/${page}`)).status, 404, page);
  }
  const expired = await call("GET", "/return/confirmed?error=access_denied&error_code=otp_expired");
  assert.match(await expired.text(), /expired/, "a link that did not confirm anything never says it did");
});

Deno.test("checkout decides trial, plan, and customer on the server and never sends an empty email", async () => {
  const { db, call, checkouts } = await setup();
  // An anonymous Supabase user carries email "" rather than no email.
  const auth = db.signIn({ id: "u1", email: "" });
  await db.seed("u1", { trialUsed: true, status: "active", paid: true, customerId: "cus_1" });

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
  const { db, call } = await setup();
  const auth = db.signIn({ id: "u1" });
  await db.seed("u1", { creditsRemaining: 5, creditsAllowance: 5 });
  const body = { feature: "summarize", amount: 2, idempotencyKey: "key-00000001" };

  for (let attempt = 0; attempt < 2; attempt += 1) {
    const response = await call("POST", "/credits/consume", { auth, body });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true, balance: 3, allowance: 5 });
  }
  assert.equal((await db.customer("u1"))?.creditsRemaining, 3);
  assert.equal(await db.count("credit_ledger"), 1);

  const next = await call("POST", "/credits/consume", { auth, body: { ...body, idempotencyKey: "key-00000002" } });
  assert.equal((await next.json()).balance, 1);
  assert.equal((await call("POST", "/credits/consume", { auth, body: { feature: "x" } })).status, 400);
});

Deno.test("credits/consume answers 402 on a short balance, and for an account that never bought credits", async () => {
  const { db, call } = await setup();
  const auth = db.signIn({ id: "u1" });
  await db.seed("u1", { creditsRemaining: 1, creditsAllowance: 5 });
  const short = await call("POST", "/credits/consume", {
    auth,
    body: { feature: "summarize", amount: 2, idempotencyKey: "key-00000001" },
  });
  assert.equal(short.status, 402);
  assert.deepEqual(await short.json(), { error: "insufficient_credits", balance: 1, allowance: 5 });
  assert.equal((await db.customer("u1"))?.creditsRemaining, 1, "nothing spent");

  const never = await call("POST", "/credits/consume", {
    auth: db.signIn({ id: "u2" }),
    body: { feature: "summarize", idempotencyKey: "key-00000002" },
  });
  assert.equal(never.status, 402);
  assert.equal((await never.json()).balance, 0);
});

Deno.test("credits/consume reads again when a webhook grant lands between its read and its write", async () => {
  const { db, call } = await setup();
  const auth = db.signIn({ id: "u1" });
  await db.seed("u1", { creditsRemaining: 5, packCreditsRemaining: 0 });
  let raced = false;
  db.beforeRpc = async (name) => {
    if (name !== "apply_customer_txn" || raced) return;
    raced = true; // a 10-credit pack lands first
    await db.landConcurrentWrite("u1", { creditsRemaining: 15, packCreditsRemaining: 10 });
  };

  const response = await call("POST", "/credits/consume", {
    auth,
    body: { feature: "summarize", amount: 2, idempotencyKey: "key-00000001" },
  });
  assert.equal((await response.json()).balance, 13, "the grant is kept, not overwritten by the stale read");
  assert.equal((await db.customer("u1"))?.creditsRemaining, 13);
});

Deno.test("the store's webhook write: skips a duplicate event, reads again on a conflict", async () => {
  const db = await FakeSupabase.start();
  const store = createSupabaseEntitlementStore(db.asClient());
  await db.seed("u1", { creditsRemaining: 5 });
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
  db.beforeRpc = async (name) => {
    if (name !== "apply_webhook_event" || raced) return;
    raced = true; // a consume lands first
    await db.landConcurrentWrite("u1", { creditsRemaining: 4 });
  };
  const written = await store.applyEvent("evt_1", grant(10));
  assert.equal(written?.[0]?.doc.creditsRemaining, 14);
  assert.equal(await store.applyEvent("evt_1", grant(10)), null, "a redelivered event writes nothing");
  assert.equal((await db.customer("u1"))?.creditsRemaining, 14);

  const created = await store.applyEvent("evt_2", [
    { uid: "new", mutate: () => ({ ...DEFAULT_ENTITLEMENTS, paid: true }) },
  ]);
  assert.equal(created?.[0]?.doc.paid, true, "rev 0 inserts the first row");

  assert.deepEqual(await store.applyEvent("evt_3", []), [], "an event with no writes is still recorded");
  assert.equal(await store.applyEvent("evt_3", []), null);
});

Deno.test("the claims writer sets paid, keeps the rest of app_metadata, and skips a deleted account", async () => {
  const db = await FakeSupabase.start();
  db.signIn({ id: "u1", app_metadata: { provider: "google" } });
  const claims = createSupabaseClaimsWriter(db.asClient());
  await claims.setPaid("u1", true);
  assert.deepEqual(db.users.get("token-u1")?.app_metadata, { provider: "google", paid: true });
  await claims.setPaid("deleted", false);
});

Deno.test("gate/events adds up in the usage table, and a feature id with a dot stays one key", async () => {
  const { db, call } = await setup();
  const auth = db.signIn({ id: "u1" });
  const action = { type: "action", name: "export", at: 1000 };
  // The second batch arrives late: it counts, and the last-event time does not move back.
  for (const events of [
    [action, action, { type: "session", name: "start", at: 990 }],
    [
      { type: "feature", name: "export.pdf", at: 900 },
      { ...action, at: 900 },
    ],
  ]) {
    assert.equal((await call("POST", "/gate/events", { auth, body: { events } })).status, 200);
  }
  const [usage] = await db.as("service_role", "select counters, sessions, last_event_at from usage where uid = 'u1'");
  assert.deepEqual(usage, {
    counters: { actions: { export: 3 }, features: { "export.pdf": 1 } },
    sessions: 1,
    last_event_at: 1000,
  });
});

Deno.test("a client reads its own customers row and the broadcasts; everything else is the server's", async () => {
  const db = await FakeSupabase.start();
  const [mine, other] = [crypto.randomUUID(), crypto.randomUUID()];
  await db.seed(mine, { paid: true });
  await db.seed(other, {});
  assert.deepEqual(await db.as("authenticated", "select uid from customers", [], mine), [{ uid: mine }]);
  assert.equal((await db.as("anon", "select id from broadcasts")).length, 1);

  const refused = [
    `update customers set doc = '{"paid": true}'`,
    "insert into customers (uid, doc) values ('x', '{}')",
    "delete from customers",
    "insert into broadcasts (id, message) values ('x', 'x')",
    "select * from billing_events",
    "select * from credit_ledger",
    "select * from usage",
    "select apply_webhook_event('evt_1', '[]')",
    "select apply_customer_txn('x', 0, '{}')",
    "select increment_usage('x', '{}', 0, 0)",
  ];
  for (const role of ["anon", "authenticated"] as const) {
    for (const sql of refused) await assert.rejects(db.as(role, sql, [], mine), /permission denied/, `${role}: ${sql}`);
  }
  await assert.rejects(db.as("anon", "select * from customers"), /permission denied/);
});

Deno.test("auth/revoke signs the user out everywhere; the webhook answers 400 to a bad signature", async () => {
  const { db, call } = await setup(
    {},
    { handleWebhook: () => Promise.reject(new WebhookVerificationError("No signatures found")) },
  );
  const auth = db.signIn({ id: "u1" });
  assert.equal((await call("POST", "/auth/revoke", { auth })).status, 200);
  assert.deepEqual(db.signOuts, [["token-u1", "global"]]);

  const webhook = await call("POST", "/billing/webhook", { body: { id: "evt_1" } });
  assert.equal(webhook.status, 400);
  assert.equal(await db.count("billing_events"), 0, "an unverified event is never marked processed");
});
