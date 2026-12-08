/**
 * The Polar adapter: subscriptions, Lifetime, trials and credit packs on
 * Polar, a merchant of record. Polar has no lookup_key field, so the kit's
 * lookup key lives in product metadata, and a product id never appears in
 * client input or env. Plain fetch and Web Crypto, no SDK, so the same file
 * runs on Node and on Deno.
 *
 * The checkout sets `external_customer_id` to the uid, and every webhook
 * carries it back as `data.customer.external_id`. Polar copies the
 * checkout's metadata (lookup key, credit amounts) onto the order and the
 * subscription, so the webhook path makes no API calls.
 *
 * Trials follow BILLING_TRIAL_DAYS as on Stripe: `allow_trial: false`
 * withholds the product's trial when the deploy offers none, and when the
 * entitlement doc says trialUsed (trial-once).
 *
 * Webhooks carry an HMAC-SHA256 of `${webhook-id}.${webhook-timestamp}.${rawBody}`
 * in the `webhook-signature` header ("v1,<base64> …"). The key depends on
 * when the endpoint secret was made: secrets from 2026-09-08 are Standard
 * Webhooks (the key is the base64 after `whsec_`), older ones are "Polar
 * HMAC" (the key is the UTF-8 bytes of the whole secret). Polar's own SDKs
 * try both, and so does verifyPolarWebhook.
 * crypto.subtle.verify compares in constant time.
 */
import { parseCredits, toCatalog } from "./catalog.js";
import {
  periodDeltas,
  purchaseDelta,
  refundDelta,
  subscriptionDelta,
  subscriptionEndedDelta,
  subscriptionStatus,
} from "./entitlements.js";
import {
  AlreadySubscribedError,
  NoBillingAccountError,
  PriceUnavailableError,
  WebhookVerificationError,
  type BillingAdapter,
  type EntitlementDelta,
  type HeaderReader,
} from "./types.js";

const API_VERSION = "2026-10";
/** The Standard Webhooks default, the same as Polar's SDK. */
const TIMESTAMP_TOLERANCE_MS = 5 * 60_000;

export interface PolarConfig {
  accessToken: string;
  webhookSecret: string;
  /** sandbox-api.polar.sh when true: a separate account with its own token. */
  sandbox?: boolean;
  successUrl: string;
  portalReturnUrl: string;
  /** BILLING_TRIAL_DAYS: 0 offers no trial, whatever the product carries. */
  trialDays: number;
  /** Tests point the adapter at a fake API. */
  fetchImpl?: typeof fetch;
  /** Replaces the 5-minute replay window (tests sign old events). */
  timestampToleranceMs?: number;
}

/** A verified webhook. `id` is the webhook-id header, the dedupe key. */
interface PolarEvent {
  id: string;
  /** When the event happened (epoch ms): the envelope's `timestamp`, else the delivery's. */
  occurredAt: number;
  type: string;
  data: Record<string, unknown>;
}

interface PolarProduct {
  id: string;
  /** null for a one-time product. */
  recurring_interval: string | null;
  metadata?: Record<string, string>;
  prices?: Array<{ amount_type?: string; price_amount?: number; price_currency?: string; is_archived?: boolean }>;
}

export function createPolarAdapter(config: PolarConfig): BillingAdapter {
  const base = config.sandbox === true ? "https://sandbox-api.polar.sh/v1" : "https://api.polar.sh/v1";
  const doFetch = config.fetchImpl ?? fetch;
  const tolerance = config.timestampToleranceMs ?? TIMESTAMP_TOLERANCE_MS;

  function send(path: string, init?: RequestInit): Promise<Response> {
    return doFetch(`${base}${path}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${config.accessToken}`,
        "Polar-Version": API_VERSION,
        ...(init?.body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
    });
  }

  /** A failed API call, with the fix when Polar refused the token. */
  function apiError(method: string, path: string, status: number, body: string): Error {
    const hint = status === 401 ? " (check POLAR_ACCESS_TOKEN; a sandbox token also needs POLAR_SANDBOX=true)" : "";
    return new Error(`[polar] ${method} ${path} → ${status}${hint} ${body.slice(0, 300)}`);
  }

  async function request<T>(path: string, init?: RequestInit): Promise<T> {
    const response = await send(path, init);
    if (!response.ok) {
      const body = await response.text().catch(() => "");
      throw apiError(init?.method ?? "GET", path, response.status, body);
    }
    return (await response.json()) as T;
  }

  /** Every product that is not archived. Polar caps a page at 100. */
  async function listProducts(): Promise<PolarProduct[]> {
    const products: PolarProduct[] = [];
    for (let page = 1; ; page += 1) {
      const { items, pagination } = await request<{ items: PolarProduct[]; pagination?: { max_page?: number } }>(
        `/products/?is_archived=false&limit=100&page=${page}`,
      );
      products.push(...items);
      if (items.length === 0 || page >= (pagination?.max_page ?? 1)) return products;
    }
  }

  return {
    async createCheckout(input) {
      const product = (await listProducts()).find((item) => item.metadata?.["lookup_key"] === input.lookupKey);
      if (product === undefined) throw new PriceUnavailableError(input.lookupKey, "product");
      if (product.recurring_interval !== null && input.hasPaidPlan === true) throw new AlreadySubscribedError();

      // Credit amounts live in the product's metadata (`credits` on packs,
      // `monthly_credits` on metered plans). The server copies them into the
      // checkout, so the webhook grants without an API call and a client
      // never supplies an amount.
      const metadata: Record<string, string> = { uid: input.uid, lookupKey: input.lookupKey };
      const packCredits = product.metadata?.["credits"];
      const monthlyCredits = product.metadata?.["monthly_credits"];
      if (packCredits !== undefined) metadata["credits"] = packCredits;
      if (monthlyCredits !== undefined) metadata["monthly_credits"] = monthlyCredits;

      const session = await request<{ url: string }>("/checkouts/", {
        method: "POST",
        body: JSON.stringify({
          products: [product.id],
          success_url: config.successUrl,
          external_customer_id: input.uid,
          metadata,
          // Trial-once: trialEligible comes from the entitlement doc, so a
          // reinstall cannot reset it. Polar's own trial-abuse check (email
          // and card fingerprint) backs it up.
          allow_trial: config.trialDays > 0 && input.trialEligible !== false,
          ...(input.email !== undefined ? { customer_email: input.email } : {}),
        }),
      });
      return { url: session.url };
    },

    async listPrices() {
      const products = await listProducts();
      return toCatalog(
        products.flatMap((product) => {
          const lookupKey = product.metadata?.["lookup_key"];
          // The seed gives each product one fixed price. Custom, free and
          // metered prices have no single amount to show.
          const price = product.prices?.find(
            (p) => p.is_archived !== true && p.amount_type === "fixed" && typeof p.price_amount === "number",
          );
          if (typeof lookupKey !== "string" || price?.price_amount === undefined) return [];
          return [
            {
              lookupKey,
              amount: price.price_amount,
              currency: price.price_currency ?? "usd",
              interval: product.recurring_interval,
              metadata: product.metadata ?? null,
            },
          ];
        }),
      );
    },

    async openPortal(input) {
      // Polar finds the customer by external id (the uid), so no customerId
      // is needed. Polar creates the customer when a checkout completes, so
      // an account that never bought answers 422 "Customer does not exist":
      // the no-billing-account case, not a server error.
      const response = await send("/customer-sessions/", {
        method: "POST",
        body: JSON.stringify({ external_customer_id: input.uid, return_url: config.portalReturnUrl }),
      });
      const body = await response.text();
      if (response.status === 422 && body.includes("Customer does not exist")) throw new NoBillingAccountError();
      if (!response.ok) throw apiError("POST", "/customer-sessions/", response.status, body);
      return { url: (JSON.parse(body) as { customer_portal_url: string }).customer_portal_url };
    },

    async handleWebhook(rawBody, headers) {
      const event = await verifyPolarWebhook(rawBody, headers, config.webhookSecret, tolerance);
      return { eventId: event.id, deltas: mapPolarEvent(event) };
    },
  };
}

/**
 * The signing keys an endpoint secret may use: the UTF-8 bytes of the whole
 * secret ("Polar HMAC", secrets made before 2026-09-08), and for a
 * `whsec_<base64>` secret the decoded base64 (Standard Webhooks, secrets
 * made since).
 */
function polarSigningKeys(secret: string): Uint8Array<ArrayBuffer>[] {
  const keys = [new TextEncoder().encode(secret)];
  if (secret.startsWith("whsec_")) {
    try {
      keys.push(Uint8Array.from(atob(secret.slice("whsec_".length)), (char) => char.charCodeAt(0)));
    } catch {
      // Not base64 after the prefix: only the Polar HMAC key can apply.
    }
  }
  return keys;
}

async function verifyPolarWebhook(
  rawBody: string | Uint8Array,
  headers: HeaderReader,
  secret: string,
  tolerance: number,
): Promise<PolarEvent> {
  const id = headers("webhook-id");
  const timestamp = headers("webhook-timestamp");
  const signatures = headers("webhook-signature");
  if (id === undefined || timestamp === undefined || signatures === undefined) {
    throw new WebhookVerificationError("[polar] missing the webhook-id, webhook-timestamp or webhook-signature header");
  }

  const timestampMs = Number(timestamp) * 1000;
  if (!Number.isFinite(timestampMs) || Math.abs(Date.now() - timestampMs) > tolerance) {
    throw new WebhookVerificationError("[polar] webhook timestamp outside the replay window");
  }

  const body = typeof rawBody === "string" ? rawBody : new TextDecoder().decode(rawBody);
  const keys = await Promise.all(
    polarSigningKeys(secret).map((raw) =>
      crypto.subtle.importKey("raw", raw, { name: "HMAC", hash: "SHA-256" }, false, ["verify"]),
    ),
  );
  const signedContent = new TextEncoder().encode(`${id}.${timestamp}.${body}`);

  let valid = false;
  for (const candidate of signatures.split(" ")) {
    const [version, value] = candidate.split(",");
    if (version !== "v1" || value === undefined) continue;
    let bytes: Uint8Array;
    try {
      bytes = Uint8Array.from(atob(value), (char) => char.charCodeAt(0));
    } catch {
      continue;
    }
    for (const key of keys) {
      if (await crypto.subtle.verify("HMAC", key, bytes as unknown as ArrayBuffer, signedContent)) {
        valid = true;
        break;
      }
    }
    if (valid) break;
  }
  if (!valid) {
    throw new WebhookVerificationError(
      "[polar] webhook signature verification failed (is POLAR_WEBHOOK_SECRET this endpoint's secret?)",
    );
  }

  let parsed: { type?: string; timestamp?: string; data?: Record<string, unknown> } | null;
  try {
    parsed = JSON.parse(body) as typeof parsed;
  } catch {
    parsed = null;
  }
  if (typeof parsed?.type !== "string" || typeof parsed.data !== "object" || parsed.data === null) {
    throw new WebhookVerificationError("[polar] webhook payload missing type/data");
  }
  // Date the event by the envelope's `timestamp`. The webhook-timestamp
  // header is when this delivery was signed, and every retry is signed
  // anew: an old event retried after a newer one would pass the stale-event guard.
  const eventTime = typeof parsed.timestamp === "string" ? Date.parse(parsed.timestamp) : Number.NaN;
  return {
    id,
    occurredAt: Number.isFinite(eventTime) ? eventTime : timestampMs,
    type: parsed.type,
    data: parsed.data,
  };
}

interface PolarCustomer {
  id?: string;
  external_id?: string | null;
}

/** The external customer id, else metadata.uid. */
function uidOf(object: Record<string, unknown>): string | null {
  const customer = object["customer"] as PolarCustomer | undefined;
  if (typeof customer?.external_id === "string" && customer.external_id !== "") {
    return customer.external_id;
  }
  const metadata = (object["metadata"] ?? {}) as Record<string, unknown>;
  const uid = metadata["uid"];
  return typeof uid === "string" && uid !== "" ? uid : null;
}

function customerIdOf(object: Record<string, unknown>): string | null {
  const customer = object["customer"] as PolarCustomer | undefined;
  if (typeof customer?.id === "string") return customer.id;
  return typeof object["customer_id"] === "string" ? object["customer_id"] : null;
}

/** Every Polar event the backend acts on, and what it changes. */
function mapPolarEvent(event: PolarEvent): EntitlementDelta[] {
  const occurredAt = event.occurredAt;
  const object = event.data;
  const metadata = (object["metadata"] ?? {}) as Record<string, unknown>;
  const uid = uidOf(object);
  if (uid === null) return [];
  const lookupKey = typeof metadata["lookupKey"] === "string" ? metadata["lookupKey"] : null;
  const periodEnd = object["current_period_end"];
  const currentPeriodEnd = typeof periodEnd === "string" ? Date.parse(periodEnd) : null;

  switch (event.type) {
    case "order.paid": {
      const customerId = customerIdOf(object);
      const billingReason = object["billing_reason"];
      if (billingReason === "purchase" || billingReason === undefined) {
        const credits = parseCredits(metadata["credits"]);
        // An order tied to a subscription is never Lifetime.
        if (credits === null && object["subscription_id"] != null) {
          return periodDeltas(uid, occurredAt, customerId, null);
        }
        return [purchaseDelta(uid, occurredAt, { customerId, lookupKey, credits })];
      }
      // The order that starts a subscription (a trial's zero-amount one
      // too) and every renewal open a billing period; a plan change
      // (subscription_update) opens none.
      if (billingReason === "subscription_create" || billingReason === "subscription_cycle") {
        return periodDeltas(uid, occurredAt, customerId, parseCredits(metadata["monthly_credits"]));
      }
      return [];
    }

    case "subscription.created":
    case "subscription.active":
    case "subscription.updated":
    case "subscription.uncanceled":
    case "subscription.past_due":
    case "subscription.canceled": {
      // Polar sends `canceled` for a cancel at period end too, and access
      // lasts until `revoked`, so the status field decides. An immediate
      // cancellation carries status canceled and cuts access.
      const status =
        subscriptionStatus(object["status"]) ?? (event.type === "subscription.canceled" ? "canceled" : undefined);
      if (status === undefined) return [];
      return [
        subscriptionDelta(uid, occurredAt, {
          status,
          plan: lookupKey,
          currentPeriodEnd,
          cancelAtPeriodEnd: object["cancel_at_period_end"] === true,
          customerId: customerIdOf(object),
        }),
      ];
    }

    case "subscription.revoked":
      return [subscriptionEndedDelta(uid, occurredAt)];

    case "order.refunded": {
      // Polar sends this for partial refunds too; only a full one takes the
      // purchase back. A subscription's refund ends it through subscription.revoked.
      if (object["status"] !== "refunded") return [];
      const credits = parseCredits(metadata["credits"]);
      if (credits === null && object["subscription_id"] != null) return [];
      return [refundDelta(uid, occurredAt, credits)];
    }

    default:
      return [];
  }
}
