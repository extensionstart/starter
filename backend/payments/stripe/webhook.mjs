/**
 * The kit's Stripe webhook endpoint, in one place for both stacks: the
 * events the backend handles, and an idempotent create. Used by
 * create-webhook.mjs (the Firebase path, `pnpm stripe:webhook`) and by the
 * wizard's payments step on the Supabase stack, which stores the returned
 * signing secret through the Management API. Plain fetch, no SDK.
 */

export const EVENTS = [
  "checkout.session.completed",
  // One-time purchases paid by a delayed method are granted here, not at
  // completion. No _failed twin: an unpaid session was never granted.
  "checkout.session.async_payment_succeeded",
  "customer.subscription.created",
  "customer.subscription.updated",
  "customer.subscription.deleted",
  "invoice.paid", // monthly credit-allowance reset
  "charge.refunded",
];

/**
 * Register `url` with exactly the events the backend handles. Skips when
 * the URL is already registered (Stripe only reveals a signing secret at
 * creation, so a rerun cannot fetch it again: delete the endpoint in the
 * dashboard and rerun to rotate). Throws with Stripe's own message on an
 * API error. The secret is returned, never printed.
 * @param {{ secretKey: string, url: string, fetchImpl?: typeof fetch }} opts
 * @returns {Promise<{ status: "exists", url: string } | { status: "created", id: string, secret: string, url: string }>}
 */
export async function createWebhookEndpoint({ secretKey, url, fetchImpl = fetch }) {
  const stripe = async (path, params) => {
    const response = await fetchImpl(`https://api.stripe.com/v1/${path}`, {
      method: params ? "POST" : "GET",
      headers: {
        Authorization: `Basic ${Buffer.from(`${secretKey}:`).toString("base64")}`,
        ...(params ? { "Content-Type": "application/x-www-form-urlencoded" } : {}),
      },
      ...(params ? { body: params.toString() } : {}),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(`Stripe: ${data.error?.message ?? response.status}`);
    return data;
  };
  const existing = await stripe("webhook_endpoints?limit=100");
  if (existing.data.some((endpoint) => endpoint.url === url)) return { status: "exists", url };
  const params = new URLSearchParams({ url });
  for (const event of EVENTS) params.append("enabled_events[]", event);
  const created = await stripe("webhook_endpoints", params);
  return { status: "created", id: created.id, secret: created.secret, url };
}
