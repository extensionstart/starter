/**
 * `pnpm stripe:webhook` (from backend/functions): the Firebase stack's
 * Stripe webhook setup. It reads STRIPE_SECRET_KEY from the environment or
 * Secret Manager, registers the endpoint with the events the backend
 * handles (skipped when it exists), and stores the signing secret as
 * STRIPE_WEBHOOK_SECRET. The function's URL follows from the project id, so
 * this works before the first deploy, and one deploy then picks up both
 * secrets. No secret is printed.
 */
import { execFileSync } from "node:child_process";
import process from "node:process";
import { fail, firebaseSecret, providerSecret } from "../deploy-env.mjs";
import { createWebhookEndpoint, EVENTS } from "./webhook.mjs";

// The webhook URL is the selected project's, so the guard runs first: a
// project that is not yours would send your Stripe events nowhere.
const { assertOwnProject } = await import("../../functions/scripts/check-project.mjs");
const projectId = assertOwnProject();
const secretKey = await providerSecret("STRIPE_SECRET_KEY");

const webhookUrl = `https://us-central1-${projectId}.cloudfunctions.net/api/billing/webhook`;

let result;
try {
  result = await createWebhookEndpoint({ secretKey, url: webhookUrl });
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
}

if (result.status === "exists") {
  if (firebaseSecret("STRIPE_WEBHOOK_SECRET") === null) {
    fail(`${webhookUrl} is registered, but its secret was never stored: delete it in the Stripe dashboard and rerun.`);
  }
  console.log(`✓ Webhook already registered for ${webhookUrl}: nothing to do.`);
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
