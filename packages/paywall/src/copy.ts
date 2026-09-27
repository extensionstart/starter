/**
 * The words on every wall, in one place: to change them, edit this file.
 * Every wall that leads to the paid plan says "Upgrade to <plan name>", the
 * credits wall says the user is out of credits, and the sign-in wall asks
 * them to sign in. The line under the title adds the one fact the reason
 * brings, if any (the allowance, the trial's length, the trial that ended).
 *
 * PaywallOverlay heads the plan picker with these words, and <Paywall> (the
 * sign-in step) shows them above its Sign in button. Numbers come from the
 * wall (paywall.config.ts) and the plan name from
 * siteConfig.pricing.paidPlanName, so neither is typed into a sentence here.
 */
import type { Period } from "./config";
import type { Wall } from "./evaluator";

export interface PaywallCopy {
  title: string;
  description: string;
  /** The way out: "Continue free" after a trial ended, "Maybe later" otherwise. */
  dismiss: string;
}

const PERIOD_WORD: Record<Period, string> = {
  day: "a day",
  week: "a week",
  month: "a month",
  ever: "in total",
};

/** "10 uses", "1 use", or "a few uses" when the wall carries no limit. */
const uses = (limit: number | undefined) =>
  limit === undefined ? "a few uses" : `${limit} ${limit === 1 ? "use" : "uses"}`;

/** The words for `wall`, naming the paid plan `paidPlanName` ("Pro" by default). */
export function paywallCopy(wall: Wall, { paidPlanName: pro = "Pro" }: { paidPlanName?: string } = {}): PaywallCopy {
  const trialDays = wall.trialDays;
  const words = (title: string, description: string, dismiss = "Maybe later"): PaywallCopy => ({
    title,
    description,
    dismiss,
  });

  const upgrade = `Upgrade to ${pro}`;
  const unlock =
    trialDays !== undefined
      ? `Try every ${pro} feature free for ${trialDays} days. Cancel anytime.`
      : `Unlock every ${pro} feature. Cancel anytime.`;

  switch (wall.reason) {
    case "pro":
    case "prompt":
      return words(upgrade, unlock);
    case "limit": {
      const per = wall.per ?? "ever";
      return words(
        upgrade,
        `The free plan includes ${uses(wall.limit)} ${PERIOD_WORD[per]}. ${pro} removes the limit.`,
      );
    }
    case "credits":
      return words("You're out of credits", "Add credits to keep going.");
    case "signin":
      return words("Sign in to continue", "Create a free account to sync your data and unlock upgrades.");
    case "trialEnded":
      return words(
        upgrade,
        `Your ${pro} trial ended. Keep every feature, or continue on the free plan.`,
        "Continue free",
      );
  }
}
