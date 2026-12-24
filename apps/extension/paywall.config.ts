/**
 * Your paywall, in one file. It answers three questions.
 *
 * 1. features: what is free and what is paid? List every feature id you pass
 *    to sendMessage("access", { feature }), each with one rule:
 *      "free"                  free for everyone; the call only counts the use
 *      "pro"                   paid plan only; a click raises the upgrade wall
 *      { free: 5, per: "day" } a free allowance per "day", "week", "month" or "ever"
 *      { credits: 1 }          costs credits, spent on the server before the work
 *    When a feature needs an account, add `signin: true` to an object rule
 *    (write "pro" as { pro: true } to do that).
 *
 * 2. trial: is there one? { days: 14 } gives the paid plan from install with no
 *    card. { days: 7, card: true } starts the trial at checkout instead (it must
 *    match the server's BILLING_TRIAL_DAYS). false means no trial.
 *
 * 3. prompt: when do you ask? A click on a locked feature always raises the
 *    wall, and so does the use that spends the last of an allowance. `prompt`
 *    adds a nudge on top: { after: { actions, days }, cooldown }, "first-run",
 *    or false for none.
 *
 * The recipes (freemium, free trial, daily limit, credits, paid only, manual)
 * are combinations of these three, and you can mix them:
 * https://extensionstart.com/docs/guides/paywall/
 *
 * Chrome Web Store policy: a config with no free feature is rejected unless it
 * sets `paidOnly: true`, and then your store listing must say so
 * (site.config.ts, store.paidDisclosure). Every wall can be closed.
 */
import type { PaywallConfig } from "@extensionstart/paywall";

export const paywallConfig = {
  features: {
    // The two demo buttons in components/YourFeature.tsx (and the on-page
    // status card) use these ids. Replace them with your own features.
    "your-free-action": { free: 10, per: "ever" }, // 10 free uses, then the wall
    "premium-demo": "pro", // Pro only: the wall appears on click
  },
  trial: false,
  prompt: false,
} satisfies PaywallConfig;

/** The feature ids, typed, so a typo at a call site fails to compile instead of gating nothing. */
export type FeatureId = keyof typeof paywallConfig.features;
declare module "@extensionstart/paywall" {
  interface Register {
    featureId: FeatureId;
  }
}
