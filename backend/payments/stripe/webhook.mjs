/**
 * The Stripe webhook endpoint for every stack: the events the backend
 * handles, and an idempotent create. The wizard's payments step and
 * `pnpm stripe:webhook` use it, and each stores the signing secret its
 * stack's way. Plain fetch, no SDK.
 */

export const EVENTS = [
  "checkout.session.completed",
  // A one-time purchase paid by a delayed method is granted here, not at
  // completion. A failed one was never granted, so no _failed event.
  "checkout.session.async_payment_succeeded",
  "customer.subscription.created",
  "customer.subscription.updated",
  "customer.subscription.deleted",
  "invoice.paid", // resets the monthly credit allowance
  "charge.refunded",
];

/**
 * Registers `url` with exactly the events the backend handles, or skips
 * when it is already registered. Stripe reveals a signing secret only at
 * creation, so to rotate it, delete the endpoint in the dashboard and rerun.
 * Throws with Stripe's own message on an API error. The secret is returned,
 * never printed.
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
