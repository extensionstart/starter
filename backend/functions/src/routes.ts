/**
 * The API both backends serve: one Hono app with the same routes, status
 * codes and bodies on Firebase and on Supabase. Routes: /health,
 * /billing/checkout|portal|prices|webhook, /credits/consume|balance,
 * /gate/events, /auth/revoke.
 *
 * The routes reach the platform only through the ports below. Each backend
 * wires them to its own auth and storage and adds what only it serves: the
 * Firebase function (src/index.ts) its /uninstall survey intake, the
 * Supabase function (functions/api/app.ts) its checkout return pages.
 */
import { Hono, type Context } from "hono";
import { cors } from "hono/cors";
import { cachedPrices, sortCatalog } from "./billing/catalog.js";
import { parseConsumeBody, type ConsumeRequest } from "./billing/credits.js";
import { isPaidStatus, processWebhookResult } from "./billing/entitlements.js";
import {
  AlreadySubscribedError,
  NoBillingAccountError,
  PriceUnavailableError,
  WebhookVerificationError,
  type BillingAdapter,
  type ClaimsWriter,
  type EntitlementStore,
} from "./billing/types.js";
import { aggregateEvents, parseGateEvents, type UsageIncrements } from "./gate-events.js";

/** The account behind a verified bearer token. */
export interface Caller {
  uid: string;
  /** Only when the account has one: an empty email must never reach a provider. */
  email?: string;
}

/** A credit spend: the balance after it, or (ok: false) the balance too short to cover it. */
export interface ConsumeResult {
  ok: boolean;
  balance: number | null;
  allowance: number | null;
}

/** What the routes need from the platform they run on. */
export interface ApiPorts {
  /** BILLING_DISABLED=true: the billing routes answer 501 (the billing module was dropped). */
  billingDisabled: boolean;
  /** Builds the payment adapter from the secrets; called on first use, then kept. */
  createAdapter: () => BillingAdapter;
  /** The request's JSON body; undefined when it has none or it does not parse. */
  readJson: (c: Context) => Promise<unknown>;
  /** The exact bytes a webhook signature covers; undefined when the platform kept none. */
  readRawBody: (c: Context) => Promise<string | Uint8Array | undefined>;
  /** The account behind a bearer token; null for any token that does not verify. */
  verifyToken: (token: string) => Promise<Caller | null>;
  /** The entitlement docs: read by checkout, portal and balance, written by the webhook only. */
  store: EntitlementStore;
  /** Mirrors `paid` into the account's auth claims when a webhook changes it. */
  claims: ClaimsWriter;
  /** Spends credits in one atomic write; a repeated idempotency key returns the recorded result. */
  consumeCredits: (uid: string, request: ConsumeRequest) => Promise<ConsumeResult>;
  /** Adds one batch of paywall events to the account's usage record. */
  recordUsage: (uid: string, usage: UsageIncrements) => Promise<void>;
  /** Ends the account's sessions everywhere; `token` is the one that asked. */
  revokeSessions: (uid: string, token: string) => Promise<void>;
  /** Where warnings and failures are logged: firebase-functions' logger, or console. */
  log: Pick<Console, "warn" | "error">;
}

/**
 * The routes on a new Hono app. `basePath` is where the platform serves the
 * function: the root on Firebase, "/api" (the function's name) on Supabase.
 */
export function createApi(ports: ApiPorts, basePath = "/") {
  const { billingDisabled, store, log } = ports;
  const app = new Hono().basePath(basePath);

  // Secrets resolve at runtime only: build the adapter lazily, once.
  let adapter: BillingAdapter | null = null;
  const billing = (): BillingAdapter => (adapter ??= ports.createAdapter());

  // Extension origins are opaque (chrome-extension://), so any origin is
  // allowed; the routes that act for a user check a bearer token, not CORS.
  app.use("*", cors());

  // BILLING_DISABLED: the billing and credit routes answer 501, before any
  // token check, and the adapter is never built.
  if (billingDisabled) {
    const disabled = async (c: Context) => c.json({ error: "billing disabled" }, 501);
    app.use("/billing/*", disabled);
    app.use("/credits/*", disabled);
  }

  // One error boundary for every route: log the real error, return a stable
  // body. Three expected domain errors answer 409: portal before any
  // purchase, a second subscription for an account that already has a paid
  // plan, and a plan with nothing purchasable behind it (the picker shows it
  // as unavailable; the fix is in the provider dashboard). Everything else
  // is a 500 logged as an error.
  app.onError((error, c) => {
    if (error instanceof NoBillingAccountError) {
      return c.json({ error: "no billing account" }, 409);
    }
    if (error instanceof AlreadySubscribedError) {
      return c.json({ error: "already subscribed" }, 409);
    }
    if (error instanceof PriceUnavailableError) {
      log.warn(`${c.req.method} ${c.req.path}: ${error.message}`);
      return c.json({ error: "plan unavailable" }, 409);
    }
    log.error(`${c.req.method} ${c.req.path} failed`, error);
    return c.json({ error: "internal" }, 500);
  });

  /** The caller of a route that acts for a user, with the token it sent; null answers 401. */
  async function authenticate(c: Context): Promise<(Caller & { token: string }) | null> {
    const authorization = c.req.header("Authorization");
    if (!authorization?.startsWith("Bearer ")) return null;
    const token = authorization.slice("Bearer ".length);
    const caller = await ports.verifyToken(token);
    return caller === null ? null : { ...caller, token };
  }

  /** GET /health → { ok: true }: liveness for the doctor, the wizard's check, and uptime checks. */
  app.get("/health", (c) => c.json({ ok: true }));

  /**
   * POST /billing/checkout  { lookupKey }  (Authorization: Bearer <token>)
   * → { url }: the provider's hosted checkout; the plan resolves by lookup
   * key, server-side.
   */
  app.post("/billing/checkout", async (c) => {
    const caller = await authenticate(c);
    if (!caller) return c.json({ error: "unauthenticated" }, 401);

    const body = (await ports.readJson(c)) as { lookupKey?: unknown } | undefined;
    const lookupKey = body?.lookupKey;
    if (typeof lookupKey !== "string" || lookupKey.length === 0) {
      return c.json({ error: "lookupKey required" }, 400);
    }

    const existing = await store.get(caller.uid);
    // PriceUnavailableError and AlreadySubscribedError → 409 via app.onError.
    const { url } = await billing().createCheckout({
      uid: caller.uid,
      lookupKey,
      // Trial-once: the entitlement doc remembers past trials, server-side.
      trialEligible: existing?.trialUsed !== true,
      // A second subscription is refused (AlreadySubscribedError → 409).
      hasPaidPlan: isPaidStatus(existing?.status ?? null),
      ...(caller.email !== undefined ? { email: caller.email } : {}),
      ...(existing?.customerId != null ? { customerId: existing.customerId } : {}),
    });
    return c.json({ url });
  });

  /**
   * GET /billing/prices → { prices }: every purchasable price that carries a
   * kit lookup key, as the plan picker renders it. Public: no token and no
   * per-user data (it is what checkout shows anyone), so the extension
   * caches it before sign-in. Nothing sits in front of the function, so each
   * warm instance keeps the list for a minute instead of calling the
   * provider on every request; Cache-Control lets the browser keep it too.
   */
  const listPrices = cachedPrices(async () => sortCatalog(await billing().listPrices()));
  app.get("/billing/prices", async (c) => {
    const prices = await listPrices();
    c.header("Cache-Control", "public, max-age=300");
    return c.json({ prices });
  });

  /**
   * POST /billing/portal  (Authorization: Bearer <token>)
   * → { url }: the provider's customer portal; 409 while the provider still
   * needs a recorded customer (Stripe: until a checkout created one).
   */
  app.post("/billing/portal", async (c) => {
    const caller = await authenticate(c);
    if (!caller) return c.json({ error: "unauthenticated" }, 401);

    const doc = await store.get(caller.uid);
    // NoBillingAccountError → 409 via app.onError.
    const { url } = await billing().openPortal({ uid: caller.uid, customerId: doc?.customerId ?? null });
    return c.json({ url });
  });

  /**
   * POST /credits/consume  { feature, amount?, idempotencyKey }
   * (Authorization: Bearer <token>)
   *
   * Spends from the server-authoritative balance, allowance portion first,
   * then rollover packs, in one atomic write with a ledger entry keyed by
   * the idempotency key: a timed-out-but-committed request replays the
   * recorded outcome instead of spending twice. 402 when the balance is
   * short, including an account that never bought credits (balance 0): a
   * credit feature is metered on every plan. Grants stay webhook-only, so
   * this route can only ever LOWER a balance.
   */
  app.post("/credits/consume", async (c) => {
    const caller = await authenticate(c);
    if (!caller) return c.json({ error: "unauthenticated" }, 401);

    const request = parseConsumeBody(await ports.readJson(c));
    if (request === null) return c.json({ error: "invalid body" }, 400);

    const { ok, balance, allowance } = await ports.consumeCredits(caller.uid, request);
    if (!ok) return c.json({ error: "insufficient_credits", balance, allowance }, 402);
    return c.json({ ok: true, balance, allowance });
  });

  /**
   * GET /credits/balance  (Authorization: Bearer <token>)
   * → { balance, allowance }: both null when credits aren't in use. The
   * extension normally reads its mirrored snapshot; this is the read path
   * for everything else (support tooling, web dashboards).
   */
  app.get("/credits/balance", async (c) => {
    const caller = await authenticate(c);
    if (!caller) return c.json({ error: "unauthenticated" }, 401);

    const doc = await store.get(caller.uid);
    return c.json({ balance: doc?.creditsRemaining ?? null, allowance: doc?.creditsAllowance ?? null });
  });

  /**
   * POST /gate/events  { events: [{type, name, at}] }  (Bearer token)
   * Mirrors client paywall events into the account's usage record:
   * uid-keyed server counters that survive a reinstall (a record; the kit
   * does not read it back).
   */
  app.post("/gate/events", async (c) => {
    const caller = await authenticate(c);
    if (!caller) return c.json({ error: "unauthenticated" }, 401);

    const events = parseGateEvents(await ports.readJson(c));
    if (events.length === 0) return c.json({ counted: 0 });

    await ports.recordUsage(caller.uid, aggregateEvents(events));
    return c.json({ counted: events.length });
  });

  /**
   * POST /auth/revoke  (Authorization: Bearer <token>)
   * Logout-everywhere: ends the account's refresh tokens; other devices'
   * sessions end when their current tokens expire (≤1h).
   */
  app.post("/auth/revoke", async (c) => {
    const caller = await authenticate(c);
    if (!caller) return c.json({ error: "unauthenticated" }, 401);
    await ports.revokeSessions(caller.uid, caller.token);
    return c.json({ ok: true });
  });

  /**
   * POST /billing/webhook: provider events. Signature verified against the
   * raw body (the adapter reads its provider's headers); event-id dedupe and
   * entitlement writes in processWebhookResult.
   */
  app.post("/billing/webhook", async (c) => {
    const rawBody = await ports.readRawBody(c);
    if (rawBody === undefined) return c.json({ error: "missing body" }, 400);

    let result;
    try {
      result = await billing().handleWebhook(rawBody, (name) => c.req.header(name));
    } catch (error) {
      // A bad or missing signature is the caller's fault: 400, logged as a
      // warning (the doctor's unsigned probe lands here). A provider-API or
      // mapping failure rethrows into onError, a 500 logged with its cause.
      // Providers retry any non-2xx, so the status split is for the logs;
      // either way the event is not marked processed, and a retry runs it
      // again.
      if (error instanceof WebhookVerificationError) {
        log.warn("webhook rejected: invalid signature", { message: error.message });
        return c.json({ error: "invalid signature" }, 400);
      }
      throw error;
    }

    return c.json(await processWebhookResult(result, store, ports.claims));
  });

  return app;
}
