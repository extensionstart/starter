/**
 * One call to Stripe's API, for the setup scripts and the doctor. Plain
 * fetch, no SDK, so a script runs without the backend's packages.
 */

/**
 * The API version the backend's Stripe SDK is built for
 * (`Stripe.API_VERSION`): raise the two together. The scripts send it with
 * every call, and the webhook endpoint they register gets its events in it,
 * whatever the account's own default version is.
 */
export const API_VERSION = "2026-12-16.endive";

/**
 * GETs `path`, or POSTs `params` to it. Throws with Stripe's own message
 * when Stripe refuses the call.
 * @param {string} secretKey
 * @param {string} path what follows /v1/, e.g. "prices?limit=1"
 * @param {URLSearchParams} [params]
 * @param {typeof fetch} [fetchImpl]
 */
export async function stripeApi(secretKey, path, params, fetchImpl = fetch) {
  const response = await fetchImpl(`https://api.stripe.com/v1/${path}`, {
    method: params ? "POST" : "GET",
    headers: { Authorization: `Bearer ${secretKey}`, "Stripe-Version": API_VERSION },
    ...(params ? { body: params } : {}),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`Stripe: ${data.error?.message ?? response.status}`);
  return data;
}
