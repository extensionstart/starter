/**
 * The Paddle Billing adapter: subscriptions, Lifetime, trials and credit
 * packs on Paddle, a merchant of record. Paddle has no lookup_key
 * field, so the kit's lookup key lives in the price's custom_data, and a
 * price id never appears in client input or env. Plain fetch and Web
 * Crypto, no SDK, so the same file runs on Node and on Deno.
 *
 * Checkout opens the transaction's `checkout.url`, which Paddle builds from
 * your default payment link (the website's /pay page hosts Paddle.js). The
 * extension only opens that URL in a tab; no provider script runs in it.
 *
 * The transaction's custom_data carries the uid, and Paddle copies it to
 * the subscription and every renewal. It says who bought, never what: the
 * client-side token on the /pay page is public, so a customer can open a
 * checkout with custom data of their own, or replace it in an open one
 * (Paddle.Checkout.open, updateCheckout). What was bought comes from the
 * custom_data of the event's price, which only the seller can set. Refund
 * adjustments carry neither, so the refund path reads the adjusted
 * transaction: the one API call in the webhook path.
 *
 * Paddle sets trials on the price, so the seed makes two variants of each
 * recurring plan. Checkout picks the trial one (custom_data.trial = "true")
 * when BILLING_TRIAL_DAYS is above 0 and the account never had a trial,
 * else the base one. The trial takes a card at the start: Paddle's checkout
 * cannot open one without.
 *
 * Webhooks carry `Paddle-Signature: ts=<unix seconds>;h1=<hex>`, an
 * HMAC-SHA256 of `${ts}:${rawBody}` keyed with the notification
 * destination's secret (pdl_ntfset_…). crypto.subtle.verify compares in
 * constant time. Every delivery attempt is signed anew.
 *
 * Paddle API keys expire (after 90 days by default, a year at most), so
 * rotating PADDLE_API_KEY is part of running this provider.
 */
import { soldPlan, toCatalog } from "./catalog.js";
import { periodDeltas, purchaseDelta, refundDelta, subscriptionDelta, subscriptionStatus } from "./entitlements.js";
import {
  AlreadySubscribedError,
  NoBillingAccountError,
  PriceUnavailableError,
  WebhookVerificationError,
  type BillingAdapter,
  type EntitlementDelta,
  type HeaderReader,
} from "./types.js";

/** Paddle's SDK allows 5 seconds. */
const TIMESTAMP_TOLERANCE_MS = 5_000;

export interface PaddleConfig {
  apiKey: string;
  webhookSecret: string;
  /** sandbox-api.paddle.com when true: a separate seller account with its own keys. */
  sandbox?: boolean;
  /** BILLING_TRIAL_DAYS: 0 checks out the base price, whatever variants exist. */
  trialDays: number;
  /** Tests point the adapter at a fake API. */
  fetchImpl?: typeof fetch;
  /** Replaces the 5-second replay window (tests sign old events). */
  timestampToleranceMs?: number;
}

/** A verified webhook envelope. */
interface PaddleEvent {
  /** The envelope's event_id (evt_…), the dedupe key. */
  id: string;
  /** The envelope's occurred_at, epoch ms. */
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

/** The refund path's lookup of the adjusted transaction. */
type TransactionLookup = (transactionId: string) => Promise<Record<string, unknown>>;

export function createPaddleAdapter(config: PaddleConfig): BillingAdapter {
  const base = config.sandbox === true ? "https://sandbox-api.paddle.com" : "https://api.paddle.com";
  const doFetch = config.fetchImpl ?? fetch;
  const tolerance = config.timestampToleranceMs ?? TIMESTAMP_TOLERANCE_MS;

  async function request<T>(path: string, init?: RequestInit): Promise<T> {
    const response = await doFetch(`${base}${path}`, {
      signal: AbortSignal.timeout(10_000),
      ...init,
      headers: {
        Authorization: `Bearer ${config.apiKey}`,
        "Paddle-Version": "1",
        ...(init?.body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
    });
    if (!response.ok) {
      const body = await response.text().catch(() => "");
      // Paddle refuses every transaction until a default payment link is set.
      if (body.includes("transaction_default_checkout_url_not_set")) {
        throw new Error(
          "[paddle] no default payment link is set: in Paddle > Checkout > Checkout settings, point it at your website's /pay page",
        );
      }
      const hint =
        response.status === 401 || response.status === 403
          ? " (check PADDLE_API_KEY: keys expire, and a sandbox key also needs PADDLE_SANDBOX=true)"
          : "";
      throw new Error(`[paddle] ${init?.method ?? "GET"} ${path} → ${response.status}${hint} ${body.slice(0, 300)}`);
    }
    return (await response.json()) as T;
  }

  /**
   * Every active price, across Paddle's cursor pages (200 at most each).
   * Only the path and query of `next` are used, so the API key never goes
   * to another host.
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

  const getTransaction: TransactionLookup = async (transactionId) =>
    (await request<{ data: Record<string, unknown> }>(`/transactions/${transactionId}`)).data;

  return {
    async createCheckout(input) {
      // Trial-once: trialEligible comes from the entitlement doc, so a
      // reinstall cannot reset it. A plan without a trial variant sells its
      // base price to everyone.
      const wantTrial = config.trialDays > 0 && input.trialEligible !== false;
      const matches = (await listActivePrices("")).filter(
        (price) => price.custom_data?.["lookup_key"] === input.lookupKey,
      );
      const baseVariant = matches.find((price) => price.custom_data?.["trial"] !== "true");
      const trialVariant = matches.find((price) => price.custom_data?.["trial"] === "true");
      const price = wantTrial ? (trialVariant ?? baseVariant) : baseVariant;
      if (price === undefined) throw new PriceUnavailableError(input.lookupKey);
      if (price.billing_cycle != null && input.hasPaidPlan === true) throw new AlreadySubscribedError();

      const { data } = await request<{ data: { checkout?: { url?: string | null } | null } }>("/transactions", {
        method: "POST",
        body: JSON.stringify({
          items: [{ price_id: price.id, quantity: 1 }],
          custom_data: { uid: input.uid },
          // No email here: the API takes only an existing customer's id, so
          // Paddle's checkout asks for it.
        }),
      });
      const url = data.checkout?.url;
      if (typeof url !== "string") {
        throw new Error(
          "[paddle] the transaction has no checkout.url: set the default payment link in Paddle > Checkout > Checkout settings",
        );
      }
      return { url };
    },

    async listPrices() {
      const prices = await listActivePrices("&include=product");
      return toCatalog(
        prices.flatMap((price) => {
          const lookupKey = price.custom_data?.["lookup_key"];
          // The trial variant carries the same key; the base price is the one listed.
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
      // A Paddle portal needs the customer id (ctm_…) the first webhook recorded.
      if (input.customerId === null) throw new NoBillingAccountError();
      const { data } = await request<{ data: { urls?: { general?: { overview?: string } } } }>(
        `/customers/${input.customerId}/portal-sessions`,
        { method: "POST", body: JSON.stringify({}) },
      );
      const overview = data.urls?.general?.overview;
      if (typeof overview !== "string") {
        throw new Error("[paddle] the portal session came back without an overview url");
      }
      // The token signs its holder in as the recorded customer, and that can
      // be somebody else: Paddle sells to the customer whose email the buyer
      // types. Without it, the portal mails a sign-in link to that address.
      const url = new URL(overview);
      url.searchParams.delete("token");
      return { url: url.href };
    },

    async handleWebhook(rawBody, headers) {
      const event = await verifyPaddleWebhook(rawBody, headers, config.webhookSecret, tolerance);
      return { eventId: event.id, deltas: await mapPaddleEvent(event, getTransaction) };
    },
  };
}

async function verifyPaddleWebhook(
  rawBody: string | Uint8Array,
  headers: HeaderReader,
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
    throw new WebhookVerificationError("[paddle] webhook timestamp outside the replay window");
  }

  const mismatch = () =>
    new WebhookVerificationError(
      "[paddle] webhook signature verification failed (is PADDLE_WEBHOOK_SECRET this notification destination's secret?)",
    );
  if (h1.length === 0 || h1.length % 2 !== 0 || /[^0-9a-fA-F]/.test(h1)) throw mismatch();
  const body = typeof rawBody === "string" ? rawBody : new TextDecoder().decode(rawBody);
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["verify"],
  );
  const signature = Uint8Array.from(h1.match(/../g) ?? [], (byte) => Number.parseInt(byte, 16));
  const valid = await crypto.subtle.verify(
    "HMAC",
    key,
    signature as unknown as ArrayBuffer,
    new TextEncoder().encode(`${ts}:${body}`),
  );
  if (!valid) throw mismatch();

  // A signed payload that is not an event gets the same 400 as a bad signature.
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
  const occurredAt = typeof parsed.occurred_at === "string" ? Date.parse(parsed.occurred_at) : Number.NaN;
  return {
    id: parsed.event_id,
    occurredAt: Number.isFinite(occurredAt) ? occurredAt : timestampMs,
    type: parsed.event_type,
    data: parsed.data,
  };
}

/** Who bought, from a transaction or a subscription. */
function buyerOf(object: Record<string, unknown>): string | null {
  const uid = (object["custom_data"] as Record<string, unknown> | null | undefined)?.["uid"];
  return typeof uid === "string" && uid !== "" ? uid : null;
}

/**
 * What they bought: the kit's plan among the prices, or null when there is
 * none. Three packs at once are three times the credits.
 */
function planOf(object: Record<string, unknown>): ReturnType<typeof soldPlan> {
  const items = (object["items"] ?? []) as Array<{ price?: PaddlePrice | null; quantity?: number }>;
  for (const { price, quantity = 1 } of items) {
    const plan = soldPlan(price?.custom_data);
    if (plan === null) continue;
    const times = (credits: number | null) => (credits === null ? null : credits * quantity);
    return { ...plan, credits: times(plan.credits), monthlyCredits: times(plan.monthlyCredits) };
  }
  return null;
}

/** Every Paddle event the backend acts on, and what it changes. */
async function mapPaddleEvent(event: PaddleEvent, getTransaction: TransactionLookup): Promise<EntitlementDelta[]> {
  const occurredAt = event.occurredAt;
  const object = event.data;
  const customerId = typeof object["customer_id"] === "string" ? object["customer_id"] : null;

  switch (event.type) {
    case "transaction.completed": {
      const uid = buyerOf(object);
      const plan = planOf(object);
      if (uid === null || plan === null) return [];
      const { lookupKey, credits, monthlyCredits } = plan;
      if (object["subscription_id"] == null) {
        return [purchaseDelta(uid, occurredAt, { id: String(object["id"]), customerId, lookupKey, credits })];
      }
      // A subscription's transaction. The checkout that created it (origin
      // web or api, a trial's zero-amount one too) and every renewal
      // (subscription_recurring) open a billing period; plan changes and
      // one-off charges open none.
      const opensPeriod = ["web", "api", "subscription_recurring"].includes(String(object["origin"]));
      return periodDeltas(uid, occurredAt, customerId, opensPeriod ? monthlyCredits : null);
    }

    case "subscription.created":
    case "subscription.activated":
    case "subscription.trialing":
    case "subscription.updated":
    case "subscription.past_due":
    case "subscription.paused":
    case "subscription.resumed":
    case "subscription.canceled": {
      const uid = buyerOf(object);
      const plan = planOf(object);
      const status = subscriptionStatus(object["status"]);
      if (uid === null || status === undefined) return [];
      // A price the kit does not sell opens nothing. An end counts whatever the price says.
      if (plan === null && status !== "canceled") return [];
      const scheduled = object["scheduled_change"] as { action?: string } | null | undefined;
      const period = object["current_billing_period"] as { ends_at?: string } | null | undefined;
      return [
        subscriptionDelta(uid, occurredAt, {
          id: String(object["id"]),
          status,
          plan: plan?.lookupKey ?? null,
          currentPeriodEnd: typeof period?.ends_at === "string" ? Date.parse(period.ends_at) : null,
          cancelAtPeriodEnd: scheduled?.action === "cancel",
          customerId,
        }),
      ];
    }

    case "adjustment.updated":
    case "adjustment.created": {
      // The money went back, once approved: a full refund, or a chargeback
      // (Paddle refunds some on their early warning). The buyer and the price
      // come from the transaction.
      const chargeback = object["action"] === "chargeback" || object["action"] === "chargeback_warning";
      const fullRefund = object["action"] === "refund" && object["type"] === "full";
      if (object["status"] !== "approved" || !(chargeback || fullRefund)) return [];
      const transactionId = object["transaction_id"];
      if (typeof transactionId !== "string") return [];
      const transaction = await getTransaction(transactionId);
      const uid = buyerOf(transaction);
      const credits = planOf(transaction)?.credits ?? null;
      if (uid === null) return [];
      // A refund does not end a subscription. Canceling it does, in its own event.
      if (credits === null && transaction["subscription_id"] != null) return [];
      return [refundDelta(uid, occurredAt, { id: transactionId, credits })];
    }

    default:
      return [];
  }
}
