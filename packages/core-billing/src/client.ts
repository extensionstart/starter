/**
 * Calls to the backend's billing and credits routes. They run in the
 * background, so a flow survives the popup closing when the provider's tab
 * opens: UI surfaces send the `billingCheckout`/`billingPortal` messages and
 * never fetch directly.
 */

import { normalizeCatalogPrice } from "./prices";
import type { CatalogPrice } from "./types";

interface BillingApi {
  /** The backend API base URL (WXT_API_URL). */
  apiUrl: string;
  /** The signed-in user's token, from the auth strategy. */
  idToken: string;
}

/** POST with the user's token; the JSON body is `{}` when the response has none. */
async function post<T>(api: BillingApi, path: string, body?: unknown) {
  const response = await fetch(`${api.apiUrl}${path}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${api.idToken}`,
      "Content-Type": "application/json",
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const payload = (await response.json().catch(() => ({}))) as Partial<T> & { error?: string };
  return { response, payload };
}

async function postForUrl(api: BillingApi, path: string, body?: unknown): Promise<string> {
  const { response, payload } = await post<{ url: string }>(api, path, body);
  if (!response.ok) throw new Error(payload.error ?? `billing request failed (${response.status})`);
  if (typeof payload.url !== "string") throw new Error("billing response has no url");
  return payload.url;
}

/** → the provider's checkout URL for the price with this lookup key. */
export function createCheckoutSession(api: BillingApi, lookupKey: string): Promise<string> {
  return postForUrl(api, "/billing/checkout", { lookupKey });
}

/** → the provider's customer portal URL; rejects until a checkout created the customer. */
export function createPortalSession(api: BillingApi): Promise<string> {
  return postForUrl(api, "/billing/portal");
}

/** Outcome of a server-side credit consume. */
interface CreditsConsumeResult {
  ok: boolean;
  /** Balance after the consume (or the current balance when exhausted);
   * null when credits are not in use for this account. */
  balance: number | null;
  allowance: number | null;
  /** Set when ok is false. */
  reason?: "exhausted";
}

/**
 * POST /credits/consume: a transactional server-side decrement. 402
 * (exhausted, including an account that never had credits) is a NORMAL
 * outcome, not an error; the idempotencyKey makes network retries
 * replay-safe. Anything else non-OK throws.
 */
export async function consumeCredits(
  api: BillingApi,
  input: { feature: string; amount?: number; idempotencyKey: string },
): Promise<CreditsConsumeResult> {
  const { response, payload } = await post<{ balance: number | null; allowance: number | null }>(
    api,
    "/credits/consume",
    { ...input, amount: input.amount ?? 1 },
  );
  const balances = { balance: payload.balance ?? null, allowance: payload.allowance ?? null };
  if (response.status === 402) return { ok: false, reason: "exhausted", ...balances };
  if (!response.ok) throw new Error(payload.error ?? `credits request failed (${response.status})`);
  return { ok: true, ...balances };
}

/**
 * GET /billing/prices: the purchasable catalog by lookup key. Public (no
 * token: it is what checkout shows anyone); the background caches it in
 * storage.local.prices and the plan picker renders from there.
 */
export async function fetchPrices(apiUrl: string): Promise<CatalogPrice[]> {
  const response = await fetch(`${apiUrl}/billing/prices`);
  const payload = (await response.json().catch(() => ({}))) as { prices?: unknown; error?: string };
  if (!response.ok) throw new Error(payload.error ?? `prices request failed (${response.status})`);
  if (!Array.isArray(payload.prices)) throw new Error("prices response has no prices");
  return payload.prices.map(normalizeCatalogPrice).filter((price): price is CatalogPrice => price !== null);
}
