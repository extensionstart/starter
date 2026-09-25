/**
 * One-command Stripe webhook setup for the Firebase stack (`pnpm stripe:webhook`
 * from backend/functions):
 *
 *   1. reads STRIPE_SECRET_KEY from the environment, else Firebase Secret
 *      Manager (`firebase functions:secrets:set STRIPE_SECRET_KEY`)
 *   2. creates the webhook endpoint with exactly the events the backend
 *      handles (webhook.mjs; idempotent — skips if the URL is already
 *      registered). The function URL is computed deterministically from the
 *      project id, so this works BEFORE the first deploy — run it before
 *      `pnpm firebase:deploy` and a single deploy picks up both secrets.
 *   3. stores the returned signing secret as STRIPE_WEBHOOK_SECRET
 *
 * Secrets never touch the terminal output. On the Supabase stack the wizard's
 * payments step does the same through webhook.mjs and the Management API.
 */
import { execFileSync } from "node:child_process";
import process from "node:process";
import { fail, providerSecret } from "../deploy-env.mjs";
import { createWebhookEndpoint, EVENTS } from "./webhook.mjs";

// The webhook URL is the selected project's, so this script is Firebase
// only, and the project guard runs first: registering YOUR Stripe webhook
// against a project that isn't yours would send its events nowhere.
// (Imported lazily: a Supabase clone has no Firebase backend.)
const { assertBuyerProject } = await import("../../functions/scripts/check-project.mjs");
const projectId = assertBuyerProject();
const secretKey = await providerSecret("STRIPE_SECRET_KEY");

const webhookUrl = `https://us-central1-${projectId}.cloudfunctions.net/api/billing/webhook`;

let result;
try {
  result = await createWebhookEndpoint({ secretKey, url: webhookUrl });
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
}

if (result.status === "exists") {
  console.log(`✓ Webhook already registered for ${webhookUrl} — nothing to do.`);
  console.log("  (To rotate its secret: delete it in the Stripe dashboard and rerun.)");
  process.exit(0);
}

execFileSync("firebase", ["functions:secrets:set", "STRIPE_WEBHOOK_SECRET", "--data-file", "-"], {
  input: result.secret,
  stdio: ["pipe", "ignore", "inherit"],
});

console.log(`✓ Webhook ${result.id} created for ${webhookUrl} (${EVENTS.length} events)`);
console.log("✓ Signing secret stored as STRIPE_WEBHOOK_SECRET");
console.log("→ Finish with: pnpm firebase:deploy");
