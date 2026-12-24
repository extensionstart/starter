/**
 * The API every backend stack serves: one Hono app, with the same routes,
 * status codes and bodies on each. The routes reach the platform only
 * through the ports below. Each stack's entry file wires them to its own
 * auth and storage, and adds the routes only that stack serves.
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
  /** Set only when the account has one: an empty email must never reach a provider. */
  email?: string;
}

/** A credit spend: the balance after it, or (ok: false) the balance that was too short. */
export interface ConsumeResult {
  ok: boolean;
  balance: number | null;
  allowance: number | null;
}

/** What the routes need from the platform they run on. */
export interface ApiPorts {
  /** BILLING_DISABLED=true: the billing and credit routes answer 501. */
  billingDisabled: boolean;
  /** Builds the payment adapter from the secrets. Called on first use, then kept. */
  createAdapter: () => BillingAdapter;
  /** The request's JSON body, or undefined when it has none or it does not parse. */
  readJson: (c: Context) => Promise<unknown>;
  /** The exact bytes a webhook signature covers, or undefined when the platform kept none. */
  readRawBody: (c: Context) => Promise<string | Uint8Array | undefined>;
  /** The account behind a bearer token, or null for any token that does not verify. */
  verifyToken: (token: string) => Promise<Caller | null>;
  /** The entitlement docs. The routes read them; only the webhook writes them. */
  store: EntitlementStore;
  /** Mirrors `paid` into the account's auth claims when a webhook changes it. */
  claims: ClaimsWriter;
  /** Spends credits in one atomic write. A repeated idempotency key returns the recorded result. */
  consumeCredits: (uid: string, request: ConsumeRequest) => Promise<ConsumeResult>;
  /** Adds one batch of paywall events to the account's usage record. */
  recordUsage: (uid: string, usage: UsageIncrements) => Promise<void>;
  /** Ends the account's sessions everywhere. `token` is the one that asked. */
  revokeSessions: (uid: string, token: string) => Promise<void>;
  /** The platform's logger, or console. */
  log: Pick<Console, "warn" | "error">;
}

/**
 * The routes on a new Hono app. `basePath` is where the platform serves the
 * function: the root, or "/api" where the function's name is in the path.
 */
export function createApi(ports: ApiPorts, basePath = "/") {
  const { billingDisabled, store, log } = ports;
  const app = new Hono().basePath(basePath);

  // Secrets resolve only at runtime, so the adapter is built on first use.
  let adapter: BillingAdapter | null = null;
  const billing = (): BillingAdapter => (adapter ??= ports.createAdapter());

  // Any origin: an extension's origin is chrome-extension://<id>, and the
  // routes that act for a user check a bearer token, not the origin.
  app.use("*", cors());

  // With billing disabled, the billing and credit routes answer 501 before
  // any token check, and the adapter is never built.
  if (billingDisabled) {
    const disabled = async (c: Context) => c.json({ error: "billing disabled" }, 501);
    app.use("/billing/*", disabled);
    app.use("/credits/*", disabled);
  }

  // One error boundary: log the real error, answer a stable body. The
  // expected billing errors are 409s (the portal before any purchase, a
  // second subscription, a plan with nothing purchasable behind it);
  // anything else is a 500 logged as an error.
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

  /** The caller of a route that acts for a user, with the token it sent. null answers 401. */
  async function authenticate(c: Context): Promise<(Caller & { token: string }) | null> {
    const authorization = c.req.header("Authorization");
    if (!authorization?.startsWith("Bearer ")) return null;
    const token = authorization.slice("Bearer ".length);
    const caller = await ports.verifyToken(token);
    return caller === null ? null : { ...caller, token };
  }

  /** GET /health → { ok: true }, for the doctor, the wizard, and uptime checks. */
  app.get("/health", (c) => c.json({ ok: true }));

  /**
   * POST /billing/checkout { lookupKey } (Bearer token) → { url }, the
   * provider's hosted checkout. The server resolves the plan by lookup key.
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
    // As the platform's proxy passes it on. A client can send its own, so it is a hint and proves nothing.
    const ip = c.req.header("X-Forwarded-For")?.split(",")[0]?.trim();
    const { url } = await billing().createCheckout({
      uid: caller.uid,
      lookupKey,
      // Trial-once: the server's entitlement doc remembers past trials.
      trialEligible: existing?.trialUsed !== true,
      // The adapter refuses a second subscription (a 409).
      hasPaidPlan: isPaidStatus(existing?.status ?? null),
      ...(caller.email !== undefined ? { email: caller.email } : {}),
      ...(ip ? { ip } : {}),
      ...(existing?.customerId != null ? { customerId: existing.customerId } : {}),
    });
    return c.json({ url });
  });

  /**
   * GET /billing/prices → { prices }: every purchasable price with a lookup
   * key, as the plan picker renders it. Public (checkout shows the same to
   * anyone), so the extension can cache it before sign-in. A warm instance
   * keeps the list for a minute, and Cache-Control lets the browser keep it too.
   */
  const listPrices = cachedPrices(async () => sortCatalog(await billing().listPrices()));
  app.get("/billing/prices", async (c) => {
    const prices = await listPrices();
    c.header("Cache-Control", "public, max-age=300");
    return c.json({ prices });
  });

  /**
   * POST /billing/portal (Bearer token) → { url }, the provider's customer
   * portal. A 409 while the provider still needs a recorded customer
   * (on Stripe, until a checkout created one).
   */
  app.post("/billing/portal", async (c) => {
    const caller = await authenticate(c);
    if (!caller) return c.json({ error: "unauthenticated" }, 401);

    const doc = await store.get(caller.uid);
    const { url } = await billing().openPortal({ uid: caller.uid, customerId: doc?.customerId ?? null });
    return c.json({ url });
  });

  /**
   * POST /credits/consume { feature, amount?, idempotencyKey } (Bearer token)
   *
   * Spends from the server's balance, allowance first, then packs, in one
   * atomic write with a ledger entry keyed by the idempotency key: a retry of
   * a request that timed out after it committed replays the recorded outcome
   * instead of spending twice. A 402 when the balance is short, including an
   * account that never bought credits: a credit feature is metered on every
   * plan. Only webhooks grant credits, so this route can only lower a balance.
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
   * GET /credits/balance (Bearer token) → { balance, allowance }, each null
   * when the account has none. The extension reads its mirrored snapshot
   * instead; this is for anything else (support tools, a web dashboard).
   */
  app.get("/credits/balance", async (c) => {
    const caller = await authenticate(c);
    if (!caller) return c.json({ error: "unauthenticated" }, 401);

    const doc = await store.get(caller.uid);
    return c.json({ balance: doc?.creditsRemaining ?? null, allowance: doc?.creditsAllowance ?? null });
  });

  /**
   * POST /gate/events { events: [{ type, name, at }] } (Bearer token)
   * Adds the extension's paywall events to the account's usage record, which
   * survives a reinstall. The kit only records it; a server-side cap you add reads it.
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
   * POST /auth/revoke (Bearer token): sign out everywhere. The account's
   * refresh tokens end now; other devices' sessions end when their current
   * tokens expire (within an hour).
   */
  app.post("/auth/revoke", async (c) => {
    const caller = await authenticate(c);
    if (!caller) return c.json({ error: "unauthenticated" }, 401);
    await ports.revokeSessions(caller.uid, caller.token);
    return c.json({ ok: true });
  });

  /**
   * POST /billing/webhook: the provider's events. The adapter verifies the
   * signature against the raw body; processWebhookResult dedupes by event id
   * and writes the entitlements.
   */
  app.post("/billing/webhook", async (c) => {
    const rawBody = await ports.readRawBody(c);
    if (rawBody === undefined) return c.json({ error: "missing body" }, 400);

    let result;
    try {
      result = await billing().handleWebhook(rawBody, (name) => c.req.header(name));
    } catch (error) {
      // A bad or missing signature is the caller's fault: a 400 logged as a
      // warning (the doctor's unsigned probe lands here). Anything else is a
      // 500 from onError. Providers retry any non-2xx, so the split only
      // decides how loudly it is logged; either way the event stays
      // unprocessed and the retry runs it again.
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
