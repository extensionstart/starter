/**
 * `pnpm stripe:listen` — forward Stripe test-mode events to the LOCAL
 * functions emulator webhook. The emulator URL embeds the active Firebase
 * project id, so it is resolved from `.firebaserc` (what `firebase use`
 * wrote) instead of being hardcoded.
 *
 * Requires the Stripe CLI (`stripe`) and a running emulator (`pnpm serve`).
 * Copy the `whsec_…` it prints into backend/functions/.secret.local.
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
  console.error("✗ Stripe CLI not found — install it: https://stripe.com/docs/stripe-cli");
  process.exit(1);
}
process.exit(result.status ?? 0);
