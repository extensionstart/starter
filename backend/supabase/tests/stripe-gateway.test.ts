/**
 * The Stripe gateway on Deno: the SDK loads its worker build here, which
 * checks webhook signatures with SubtleCrypto (constructEventAsync), what
 * Supabase Edge provides. Signed locally with Stripe's scheme (an HMAC of
 * `<timestamp>.<body>`); no network, no Stripe account.
 */
import assert from "node:assert/strict";
import { createStripeGateway } from "../functions/api/core/stripe-gateway.ts";
import { WebhookVerificationError } from "../functions/api/core/types.ts";

const SECRET = "whsec_test_secret";
const payload = JSON.stringify({ id: "evt_1", object: "event", type: "checkout.session.completed", data: {} });

async function sign(body: string, secret = SECRET): Promise<string> {
  const timestamp = Math.floor(Date.now() / 1000);
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
  ]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(`${timestamp}.${body}`)));
  return `t=${timestamp},v1=${Array.from(mac, (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

Deno.test("a correctly signed event verifies and comes back parsed", async () => {
  const gateway = createStripeGateway("sk_test_unused", SECRET);
  const event = await gateway.verifyWebhook(payload, await sign(payload));
  assert.equal(event.id, "evt_1");
  assert.equal(event.type, "checkout.session.completed");
});

Deno.test("a tampered body, another secret, or no signature is a WebhookVerificationError", async () => {
  const gateway = createStripeGateway("sk_test_unused", SECRET);
  const cases: Array<[string, string]> = [
    [payload.replace("evt_1", "evt_2"), await sign(payload)],
    [payload, await sign(payload, "whsec_someone_else")],
    [payload, ""],
  ];
  for (const [body, signature] of cases) {
    await assert.rejects(gateway.verifyWebhook(body, signature), WebhookVerificationError);
  }
});
