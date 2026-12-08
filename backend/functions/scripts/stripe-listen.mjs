/**
 * `pnpm stripe:listen`: forwards Stripe test-mode events to the local
 * functions emulator's webhook route, whose URL holds the project id from
 * .firebaserc. Needs the Stripe CLI and a running emulator (`pnpm serve`).
 * Copy the `whsec_…` it prints into backend/functions/.secret.local as
 * STRIPE_WEBHOOK_SECRET.
 */
import { spawnSync } from "node:child_process";
import process from "node:process";
import { EVENTS } from "../../payments/stripe/webhook.mjs";
import { assertOwnProject } from "./check-project.mjs";

const projectId = assertOwnProject();
const forwardTo = `http://127.0.0.1:5001/${projectId}/us-central1/api/billing/webhook`;
// The events the deployed webhook is registered for, so local testing sees
// the same ones. Current Stripe CLI versions also refuse --forward-to without
// an event selection.
const events = EVENTS.join(",");

console.log(`→ stripe listen --events ${events} --forward-to ${forwardTo}`);
const result = spawnSync("stripe", ["listen", "--events", events, "--forward-to", forwardTo], {
  stdio: "inherit",
});
if (result.error?.code === "ENOENT") {
  console.error("✗ Stripe CLI not found. Install it: https://stripe.com/docs/stripe-cli");
  process.exit(1);
}
process.exit(result.status ?? 0);
