/**
 * `pnpm stripe:listen`: forwards Stripe test-mode events to the local
 * functions emulator's webhook route, whose URL holds the project id from
 * .firebaserc. Needs the Stripe CLI and a running emulator (`pnpm serve`).
 * Copy the `whsec_…` it prints into backend/functions/.secret.local as
 * STRIPE_WEBHOOK_SECRET.
 */
import { spawnSync } from "node:child_process";
import process from "node:process";
import { assertBuyerProject } from "./check-project.mjs";

const projectId = assertBuyerProject();
const forwardTo = `http://127.0.0.1:5001/${projectId}/us-central1/api/billing/webhook`;

console.log(`→ stripe listen --forward-to ${forwardTo}`);
const result = spawnSync("stripe", ["listen", "--forward-to", forwardTo], {
  stdio: "inherit",
});
if (result.error?.code === "ENOENT") {
  console.error("✗ Stripe CLI not found. Install it: https://stripe.com/docs/stripe-cli");
  process.exit(1);
}
process.exit(result.status ?? 0);
