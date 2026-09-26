/**
 * Paddle Billing adapter — the same pricing models as Stripe
 * (monthly/yearly/lifetime, cardless trials, credit packs) on Paddle's
 * merchant-of-record rails. Prices are resolved by the kit's lookup key
 * stored in price custom_data (Paddle has no lookup_key field); raw price
 * ids never appear in client input or env. Plain fetch + Web Crypto, no
 * SDK: the same file runs on Cloud Functions (Node) and Supabase Edge (Deno).
 *
 * Checkout returns the transaction's `checkout.url`: Paddle builds it from
 * the seller's default payment link (a one-page Paddle.js host on the
 * buyer's approved site — apps/site ships one) or a hosted pay.paddle.io
 * link. Either way the extension only ever opens a URL in a tab; no
 * provider JS runs in the extension.
 *
 * uid propagation: transaction `custom_data` — Paddle copies it to the
 * created subscription and every renewal transaction, so lifecycle webhooks
 * are self-contained. The one exception is refunds: `adjustment.updated`
 * payloads carry no custom_data, so the adapter fetches the adjusted
 * transaction to recover { uid, credits } (the only API read in a webhook
 * path, refunds are rare).
 *
 * Trials: Paddle configures trials on the PRICE (`trial_period`). Checkout
 * picks between two seeded price variants: the trial price
 * (custom_data.trial = "true") when the deploy offers a trial
 * (BILLING_TRIAL_DAYS above 0) and the account never had one (server
 * trial-once), the base price otherwise; with no trial variant seeded,
 * everyone gets the base price.
 *
 * Webhook signatures: `Paddle-Signature: ts=<unix seconds>;h1=<hex hmac>`,
 * signed content `${ts}:${rawBody}` (raw bytes, no re-serialization),
 * HMAC-SHA256 keyed with the notification destination's pdl_ntfset_… secret.
 * crypto.subtle.verify is timing-safe by construction. Paddle's SDK enforces
 * a 5 second timestamp tolerance; deliveries are re-signed per attempt.
 *
 * Operational note: Paddle API keys EXPIRE (90 days by default, one year
 * max) — rotation is part of running this provider.
 */
import { parseCredits, toCatalog } from "./catalog.js";
import { periodDeltas, purchaseDelta, refundDelta, subscriptionDelta, subscriptionStatus } from "./entitlements.js";
import {
  AlreadySubscribedError,
  NoBillingAccountError,
  PriceUnavailableError,
  WebhookVerificationError,
  type BillingAdapter,
  type EntitlementDelta,
} from "./types.js";

const TIMESTAMP_TOLERANCE_MS = 5_000;

export interface PaddleConfig {
  apiKey: string;
  webhookSecret: string;
  /** sandbox-api.paddle.com when true — separate seller account and keys. */
  sandbox?: boolean;
  /** BILLING_TRIAL_DAYS: 0 checks out the base price, whatever variants exist. */
  trialDays: number;
  /** Tests point the adapter at a fake API. */
  fetchImpl?: typeof fetch;
  /** Override the replay window (tests sign historical events). */
  timestampToleranceMs?: number;
}

/** A verified webhook envelope. */
export interface PaddleEvent {
  /** Envelope event_id (evt_…) — the dedupe key. */
  id: string;
  /** Envelope occurred_at, epoch ms. */
  occurredAt: number;
  type: string;
  data: Record<string, unknown>;
}

interface PaddlePrice {
  id: string;
  custom_data?: Record<string, string> | null;
  unit_price?: { amount: string; currency_code: string };
  billing_cycle?: { interval: string; frequency: number } | null;
  /** Present with `include=product`. */
  product?: { status?: string } | null;
}

/** The refund lane's lookup: the adjusted transaction's custom_data. */
type TransactionLookup = (
  transactionId: string,
) => Promise<{ customData: Record<string, unknown>; subscriptionId: string | null }>;

export function createPaddleAdapter(config: PaddleConfig): BillingAdapter {
  const base = config.sandbox === true ? "https://sandbox-api.paddle.com" : "https://api.paddle.com";
  const doFetch = config.fetchImpl ?? fetch;
  const tolerance = config.timestampToleranceMs ?? TIMESTAMP_TOLERANCE_MS;

  async function request<T>(path: string, init?: RequestInit): Promise<T> {
    const response = await doFetch(`${base}${path}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${config.apiKey}`,
        ...(init?.body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
    });
    if (!response.ok) {
      const body = await response.text().catch(() => "");
      // Live-QA'd: Paddle refuses ALL transaction creation until the seller
      // sets a default payment link — surface the fix, not just the status.
      if (body.includes("transaction_default_checkout_url_not_set")) {
        throw new Error(
          "[paddle] no default payment link set — Paddle > Checkout > Checkout settings, point it at your site's /pay page (apps/site ships one)",
        );
      }
      throw new Error(`[paddle] ${init?.method ?? "GET"} ${path} → ${response.status} ${body.slice(0, 300)}`);
    }
    return (await response.json()) as T;
  }

  /**
   * Every active price, following Paddle's cursor pages (200 at most per
   * page). Only the path and query of `next` are used, so the API key never
   * travels to another host.
   */
  async function listActivePrices(query: string): Promise<PaddlePrice[]> {
    const prices: PaddlePrice[] = [];
    let path: string | null = `/prices?status=active&per_page=200${query}`;
    while (path !== null) {
      const page: { data: PaddlePrice[]; meta?: { pagination?: { has_more?: boolean; next?: string | null } } } =
        await request(path);
      prices.push(...page.data);
      const next = page.meta?.pagination?.has_more === true ? page.meta.pagination.next : null;
      if (typeof next === "string" && next !== "") {
        const url = new URL(next, base);
        path = `${url.pathname}${url.search}`;
      } else {
        path = null;
      }
    }
    return prices;
  }

  const getTransaction: TransactionLookup = async (transactionId) => {
    const { data } = await request<{
      data: { custom_data?: Record<string, string> | null; subscription_id?: string | null };
    }>(`/transactions/${transactionId}`);
    return { customData: data.custom_data ?? {}, subscriptionId: data.subscription_id ?? null };
  };

  return {
    async createCheckout(input) {
      // The trial variant only when the deploy offers a trial and the
      // account never had one (the route passes trialEligible from the
      // entitlement doc, so a reinstall can't reset it). A plan seeded with
      // a trial has two variants; custom_data.trial = "true" carries the
      // trial_period.
      const wantTrial = config.trialDays > 0 && input.trialEligible !== false;
      const matches = (await listActivePrices("")).filter(
        (price) => price.custom_data?.["lookup_key"] === input.lookupKey,
      );
      const baseVariant = matches.find((price) => price.custom_data?.["trial"] !== "true");
      const trialVariant = matches.find((price) => price.custom_data?.["trial"] === "true");
      const price = wantTrial ? (trialVariant ?? baseVariant) : baseVariant;
      if (price === undefined) throw new PriceUnavailableError(input.lookupKey);
      if (price.billing_cycle != null && input.hasPaidPlan === true) throw new AlreadySubscribedError();

      // Credit amounts live in Paddle PRICE custom_data (`credits` on packs,
      // `monthly_credits` on metered plans) — copied into transaction
      // custom_data here, so Paddle propagates them to the subscription and
      // every webhook can grant without an API call (credits invariant).
      const customData: Record<string, string> = { uid: input.uid, lookupKey: input.lookupKey };
      const packCredits = price.custom_data?.["credits"];
      const monthlyCredits = price.custom_data?.["monthly_credits"];
      if (packCredits !== undefined) customData["credits"] = packCredits;
      if (monthlyCredits !== undefined) customData["monthly_credits"] = monthlyCredits;

      const { data } = await request<{ data: { checkout?: { url?: string | null } | null } }>("/transactions", {
        method: "POST",
        body: JSON.stringify({
          items: [{ price_id: price.id, quantity: 1 }],
          custom_data: customData,
          ...(input.email !== undefined ? { customer: { email: input.email } } : {}),
        }),
      });
      const url = data.checkout?.url;
      if (typeof url !== "string") {
        throw new Error(
          "[paddle] transaction has no checkout.url — set the default payment link under Paddle > Checkout settings",
        );
      }
      return { url };
    },

    async listPrices() {
      const prices = await listActivePrices("&include=product");
      return toCatalog(
        prices.flatMap((price) => {
          const lookupKey = price.custom_data?.["lookup_key"];
          // The trial variant carries the same key; the base price is the catalog.
          if (typeof lookupKey !== "string" || price.custom_data?.["trial"] === "true") return [];
          if (price.product != null && price.product.status === "archived") return [];
          const amount = price.unit_price?.amount;
          const currency = price.unit_price?.currency_code;
          if (typeof amount !== "string" || typeof currency !== "string") return [];
          return [
            {
              lookupKey,
              amount,
              currency,
              interval: price.billing_cycle?.interval ?? null,
              intervalCount: price.billing_cycle?.frequency ?? 1,
              metadata: price.custom_data ?? null,
            },
          ];
        }),
      );
    },

    async openPortal(input) {
      // Paddle portals are minted per customer id (ctm_…), recorded by the
      // first webhook that carries one.
      if (input.customerId === null) throw new NoBillingAccountError();
      const { data } = await request<{ data: { urls?: { general?: { overview?: string } } } }>(
        `/customers/${input.customerId}/portal-sessions`,
        { method: "POST", body: JSON.stringify({}) },
      );
      const url = data.urls?.general?.overview;
      if (typeof url !== "string") throw new Error("[paddle] portal session has no overview url");
      return { url };
    },

    async handleWebhook(rawBody, headers) {
      const event = await verifyPaddleWebhook(rawBody, headers, config.webhookSecret, tolerance);
      return { eventId: event.id, deltas: await mapPaddleEvent(event, getTransaction) };
    },
  };
}

async function verifyPaddleWebhook(
  rawBody: string | Uint8Array,
  headers: (name: string) => string | undefined,
  secret: string,
  tolerance: number,
): Promise<PaddleEvent> {
  const signatureHeader = headers("paddle-signature");
  if (signatureHeader === undefined) throw new WebhookVerificationError("[paddle] missing paddle-signature header");

  const parts = new Map<string, string>();
  for (const part of signatureHeader.split(";")) {
    const [key, value] = part.split("=");
    if (key !== undefined && value !== undefined) parts.set(key.trim(), value.trim());
  }
  const ts = parts.get("ts");
  const h1 = parts.get("h1");
  if (ts === undefined || h1 === undefined) {
    throw new WebhookVerificationError("[paddle] malformed paddle-signature header");
  }

  const timestampMs = Number(ts) * 1000;
  if (!Number.isFinite(timestampMs) || Math.abs(Date.now() - timestampMs) > tolerance) {
    throw new WebhookVerificationError("[paddle] webhook timestamp outside tolerance");
  }

  const body = typeof rawBody === "string" ? rawBody : new TextDecoder().decode(rawBody);
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["verify"],
  );
  if (h1.length === 0 || h1.length % 2 !== 0 || /[^0-9a-fA-F]/.test(h1)) {
    throw new WebhookVerificationError("[paddle] webhook signature verification failed");
  }
  const signature = Uint8Array.from(h1.match(/../g) ?? [], (byte) => Number.parseInt(byte, 16));
  const valid = await crypto.subtle.verify(
    "HMAC",
    key,
    signature as unknown as ArrayBuffer,
    new TextEncoder().encode(`${ts}:${body}`),
  );
  if (!valid) throw new WebhookVerificationError("[paddle] webhook signature verification failed");

  // Signed but unreadable is still not an event we can apply: the same
  // 400 as a bad signature, like the other adapters.
  let parsed: { event_id?: string; event_type?: string; occurred_at?: string; data?: Record<string, unknown> } | null;
  try {
    parsed = JSON.parse(body) as typeof parsed;
  } catch {
    parsed = null;
  }
  if (
    typeof parsed?.event_id !== "string" ||
    typeof parsed.event_type !== "string" ||
    typeof parsed.data !== "object" ||
    parsed.data === null
  ) {
    throw new WebhookVerificationError("[paddle] webhook payload missing event_id/event_type/data");
  }
  const occurredAt = typeof parsed.occurred_at === "string" ? Date.parse(parsed.occurred_at) : timestampMs;
  return {
    id: parsed.event_id,
    occurredAt: Number.isFinite(occurredAt) ? occurredAt : timestampMs,
    type: parsed.event_type,
    data: parsed.data,
  };
}

function uidOf(customData: Record<string, unknown>): string | null {
  const uid = customData["uid"];
  return typeof uid === "string" && uid !== "" ? uid : null;
}

/** The webhook event table — one place, exhaustively tested. */
async function mapPaddleEvent(event: PaddleEvent, getTransaction: TransactionLookup): Promise<EntitlementDelta[]> {
  const occurredAt = event.occurredAt;
  const object = event.data;
  const customData = (object["custom_data"] ?? {}) as Record<string, unknown>;
  const customerId = typeof object["customer_id"] === "string" ? object["customer_id"] : null;
  const lookupKey = typeof customData["lookupKey"] === "string" ? customData["lookupKey"] : null;

  switch (event.type) {
    case "transaction.completed": {
      const uid = uidOf(customData);
      if (uid === null) return [];
      if (object["subscription_id"] == null) {
        return [
          purchaseDelta(uid, occurredAt, { customerId, lookupKey, credits: parseCredits(customData["credits"]) }),
        ];
      }
      // A subscription's transaction. The checkout that created it (origin
      // web or api, a trial's zero-amount checkout too) and every renewal
      // (subscription_recurring) open a billing period; plan changes and
      // one-off charges open none.
      const opensPeriod = ["web", "api", "subscription_recurring"].includes(String(object["origin"]));
      return periodDeltas(
        uid,
        occurredAt,
        customerId,
        opensPeriod ? parseCredits(customData["monthly_credits"]) : null,
      );
    }

    case "subscription.created":
    case "subscription.activated":
    case "subscription.trialing":
    case "subscription.updated":
    case "subscription.past_due":
    case "subscription.paused":
    case "subscription.resumed":
    case "subscription.canceled": {
      const uid = uidOf(customData);
      const status = subscriptionStatus(object["status"]);
      if (uid === null || status === undefined) return [];
      const scheduled = object["scheduled_change"] as { action?: string } | null | undefined;
      const period = object["current_billing_period"] as { ends_at?: string } | null | undefined;
      const ended = status === "canceled";
      return [
        subscriptionDelta(uid, occurredAt, {
          status,
          plan: lookupKey,
          currentPeriodEnd: !ended && typeof period?.ends_at === "string" ? Date.parse(period.ends_at) : null,
          cancelAtPeriodEnd: !ended && scheduled?.action === "cancel",
          customerId,
        }),
      ];
    }

    case "adjustment.updated":
    case "adjustment.created": {
      // Refund/chargeback lane; only a full, approved adjustment takes the
      // purchase back. Adjustment payloads carry no custom_data: recover it
      // from the adjusted transaction.
      if (object["action"] !== "refund" && object["action"] !== "chargeback") return [];
      if (object["status"] !== "approved" || object["type"] !== "full") return [];
      const transactionId = object["transaction_id"];
      if (typeof transactionId !== "string") return [];
      const transaction = await getTransaction(transactionId);
      const uid = uidOf(transaction.customData);
      if (uid === null) return [];
      const credits = parseCredits(transaction.customData["credits"]);
      // Subscription refunds resolve via subscription.canceled.
      if (credits === null && transaction.subscriptionId !== null) return [];
      return [refundDelta(uid, occurredAt, credits)];
    }

    default:
      return [];
  }
}
