/**
 * The whole paywall decision, in one file. Three questions:
 *
 *   1. features  What is free and what is Pro? Every feature id you pass to
 *                sendMessage("access", { feature }) with its own free allowance:
 *                "free" | "pro" | { free: 5, per: "day" } | { credits: 1 }
 *   2. trial     Is there a trial? { days: 14 } gives full Pro from install,
 *                no card; { days: 7, card: true } starts it at checkout (must
 *                match the server's BILLING_TRIAL_DAYS). false = no trial.
 *   3. prompt    When do we ask? A click on a locked feature always raises the
 *                wall, and so does the use that spends an allowance. The
 *                prompt is the extra nudge after value:
 *                { after: { actions, days }, cooldown } | "first-run" | false
 *
 * Recipes (https://extensionstart.com/docs/guides/paywall/): freemium (this
 * file: a lifetime free allowance on the core action, Pro extras locked),
 * free trial (add `trial`), daily limit ({ free: N, per: "day" }), credits
 * ({ credits: N }), paid only (`paidOnly: true` + listing disclosure),
 * manual (`prompt: false`, walls only from locked clicks). Mix freely;
 * every line is one of them.
 *
 * Store-policy guard: the engine refuses a config with no free feature
 * unless `paidOnly: true`, and every wall can be closed.
 */
import type { PaywallConfig } from "@extensionstart/paywall";

export const paywallConfig = {
  features: {
    // The demo card in the popup and side panel (components/YourFeature.tsx)
    // and the on-page status card both call these two.
    "your-free-action": { free: 10, per: "ever" }, // 10 free uses, then the wall
    "premium-demo": "pro", // Pro only: the wall appears on click
  },
  trial: false,
  prompt: false, // the allowance is the ask; a nudge policy is optional on top
} satisfies PaywallConfig;

/** Typed feature ids for callsites: a typo fails to compile instead of gating nothing. */
export type FeatureId = keyof typeof paywallConfig.features;
