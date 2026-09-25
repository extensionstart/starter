/**
 * Polar adapter — the same pricing models as Stripe (monthly/yearly/
 * lifetime, card-collected trials, credit packs) on Polar's merchant-of-record
 * rails. Products are resolved by the kit's lookup key stored in product
 * metadata (Polar has no lookup_key field); raw product ids never appear in
 * client input or env. Plain fetch + Web Crypto, no SDK: the same file runs
 * on Cloud Functions (Node) and Supabase Edge (Deno).
 *
 * uid propagation: `external_customer_id` on the checkout session — Polar
 * links or creates the customer under that id, and every webhook carries
 * `data.customer.external_id`. Checkout `metadata` (lookupKey, credit
 * amounts) is copied by Polar onto the resulting order AND subscription, so
 * webhooks are self-contained: no API reads in the webhook path.
 *
 * Trials follow BILLING_TRIAL_DAYS, as on Stripe: `allow_trial: false`
 * suppresses the product's configured trial when the deploy offers none
 * (a product seeded with a trial keeps it otherwise) and, trial-once, when
 * the entitlement doc says trialUsed.
 *
 * Webhook signatures: Standard Webhooks. Headers `webhook-id`,
 * `webhook-timestamp` (unix seconds), `webhook-signature` ("v1,<base64> …");
 * signed content is `${id}.${timestamp}.${rawBody}`, HMAC-SHA256 keyed with
 * the raw UTF-8 bytes of the endpoint secret. crypto.subtle.verify is
 * timing-safe by construction.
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
} from "./types.js";

const API_VERSION = "2026-10";
/** Standard-webhooks default tolerance (Polar SDK ships the same). */
const TIMESTAMP_TOLERANCE_MS = 5 * 60_000;

export interface PolarConfig {
  accessToken: string;
  webhookSecret: string;
  /** sandbox-api.polar.sh when true — separate account, separate token. */
  sandbox?: boolean;
  successUrl: string;
  portalReturnUrl: string;
  /** BILLING_TRIAL_DAYS: 0 offers no trial, whatever the product carries. */
  trialDays: number;
  /** Tests point the adapter at a fake API. */
  fetchImpl?: typeof fetch;
  /** Override the ±5 min replay window (tests sign historical events). */
  timestampToleranceMs?: number;
}

/** A verified webhook: `id` is the webhook-id header, the Standard Webhooks dedupe key. */
export interface PolarEvent {
  id: string;
  /**
   * When the event happened, epoch ms: the envelope's `timestamp` (the
   * webhook-timestamp header, the delivery time, only if it is missing).
   */
  occurredAt: number;
  type: string;
  data: Record<string, unknown>;
}

interface PolarProduct {
  id: string;
  /** null = one-time product. */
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

  async function request<T>(path: string, init?: RequestInit): Promise<T> {
    const response = await send(path, init);
    if (!response.ok) {
      const body = await response.text().catch(() => "");
      throw new Error(`[polar] ${init?.method ?? "GET"} ${path} → ${response.status} ${body.slice(0, 300)}`);
    }
    return (await response.json()) as T;
  }

  /**
   * Every non-archived product, page by page: Polar caps a page at 100.
   * Polar has no lookup_key field, so the kit key lives in product metadata
   * and resolution lists + matches.
   */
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

      // Credit amounts live in Polar PRODUCT metadata (`credits` on packs,
      // `monthly_credits` on metered plans) — copied into checkout metadata
      // here so Polar propagates them to the order/subscription and the
      // webhook can grant without an API call (credits invariant).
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
          // A trial only when the deploy offers one and the account never had
          // one: trial-once is server-enforced (the route passes trialEligible
          // from the entitlement doc, so a reinstall can't reset it), and
          // Polar's own trial-abuse prevention (email + card fingerprint)
          // backs it up.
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
          // The kit seeds one fixed price per product; custom, free, and
          // metered price types have no single amount to show.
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
      // Polar resolves the customer by external id — the uid — so the portal
      // works even before any customerId patch landed. Live-QA'd: Polar
      // creates the customer when a checkout completes, so a never-purchased
      // uid 422s with "Customer does not exist", the kit's no-billing-account
      // case, not a server error.
      const response = await send("/customer-sessions/", {
        method: "POST",
        body: JSON.stringify({ external_customer_id: input.uid, return_url: config.portalReturnUrl }),
      });
      const body = await response.text();
      if (response.status === 422 && body.includes("Customer does not exist")) throw new NoBillingAccountError();
      if (!response.ok) throw new Error(`[polar] POST /customer-sessions/ → ${response.status} ${body.slice(0, 300)}`);
      return { url: (JSON.parse(body) as { customer_portal_url: string }).customer_portal_url };
    },

    async handleWebhook(rawBody, headers) {
      const event = await verifyPolarWebhook(rawBody, headers, config.webhookSecret, tolerance);
      return { eventId: event.id, deltas: mapPolarEvent(event) };
    },
  };
}

async function verifyPolarWebhook(
  rawBody: string | Uint8Array,
  headers: (name: string) => string | undefined,
  secret: string,
  tolerance: number,
): Promise<PolarEvent> {
  const id = headers("webhook-id");
  const timestamp = headers("webhook-timestamp");
  const signatures = headers("webhook-signature");
  if (id === undefined || timestamp === undefined || signatures === undefined) {
    throw new WebhookVerificationError("[polar] missing standard-webhooks headers");
  }

  const timestampMs = Number(timestamp) * 1000;
  if (!Number.isFinite(timestampMs) || Math.abs(Date.now() - timestampMs) > tolerance) {
    throw new WebhookVerificationError("[polar] webhook timestamp outside tolerance");
  }

  const body = typeof rawBody === "string" ? rawBody : new TextDecoder().decode(rawBody);
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["verify"],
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
    if (await crypto.subtle.verify("HMAC", key, bytes as unknown as ArrayBuffer, signedContent)) {
      valid = true;
      break;
    }
  }
  if (!valid) throw new WebhookVerificationError("[polar] webhook signature verification failed");

  let parsed: { type?: string; timestamp?: string; data?: Record<string, unknown> } | null;
  try {
    parsed = JSON.parse(body) as typeof parsed;
  } catch {
    parsed = null;
  }
  if (typeof parsed?.type !== "string" || typeof parsed.data !== "object" || parsed.data === null) {
    throw new WebhookVerificationError("[polar] webhook payload missing type/data");
  }
  // Date the event by the envelope's `timestamp`, when it happened. The
  // webhook-timestamp header is when this delivery attempt was signed,
  // and Standard Webhooks re-signs every retry: an old event retried
  // after a newer one landed would pass the stale-event guard.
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

/** uid = the external customer id; metadata.uid is the fallback. */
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

/** The webhook event table — one place, exhaustively tested. */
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
        // A one-time product without credits is Lifetime only when no
        // subscription is attached; an order tied to a subscription never is.
        if (credits === null && object["subscription_id"] != null) {
          return periodDeltas(uid, occurredAt, customerId, null);
        }
        return [purchaseDelta(uid, occurredAt, { customerId, lookupKey, credits })];
      }
      // The order that starts a subscription (a trial's zero-amount order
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
    case "subscription.past_due": {
      const status = subscriptionStatus(object["status"]);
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

    case "subscription.canceled": {
      // Polar fires `canceled` for cancel-at-period-end: the customer stays
      // entitled until `revoked`. Map through the status field so an
      // immediate cancellation (status canceled) still cuts access.
      const status = subscriptionStatus(object["status"]) ?? "canceled";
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
      // purchase back. Subscription refunds resolve via subscription.revoked.
      if (object["status"] !== "refunded") return [];
      const credits = parseCredits(metadata["credits"]);
      if (credits === null && object["subscription_id"] != null) return [];
      return [refundDelta(uid, occurredAt, credits)];
    }

    default:
      return [];
  }
}
