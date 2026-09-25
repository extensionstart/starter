import { useEffect, useState } from "react";
import { Gem } from "lucide-react";
import type { BillingState } from "@extensionstart/core-billing";
import { usePlan } from "@extensionstart/paywall/react"; // module:paywall
import { Badge, Button, cn, ListItem } from "@extensionstart/ui";
import PlanPicker from "@/components/PlanPicker";
import { useBilling } from "@/hooks/useBilling";
import { siteConfig } from "@/site.config";

const PREMIUM_ENABLED = import.meta.env.WXT_PREMIUM === "true";

/**
 * The plan's status chip, one vocabulary for the plan row (keyed by billing
 * state) and the on-page status card (keyed by plan source, or guest).
 * Warning is for what needs the user; a cancellation they chose is neutral.
 */
export const PLAN_CHIPS = {
  guest: { label: "Guest", variant: "default" },
  free: { label: "Free", variant: "default" },
  paid: { label: siteConfig.pricing.paidPlanName, variant: "success" },
  trial: { label: "Trial", variant: "success" },
  active: { label: "Active", variant: "success" },
  past_due: { label: "Payment issue", variant: "warning" },
  cancel_pending: { label: "Canceled", variant: "default" },
  lifetime: { label: "Lifetime", variant: "success" },
} as const;

/** "Sep 29" in the user's locale, with the year when it is not this one. */
function formatDay(ms: number): string {
  const date = new Date(ms);
  const thisYear = date.getFullYear() === new Date().getFullYear();
  return date.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    ...(thisYear ? {} : { year: "numeric" }),
  });
}

/** The line under the plan: the date the state turns on, or what to do. */
function planDetail(state: BillingState, periodEnd: number | null): string | null {
  if (state === "past_due") return "Update your payment method";
  if (periodEnd === null) return null;
  switch (state) {
    case "trial":
      return `Trial ends ${formatDay(periodEnd)}`;
    case "active":
      return `Renews ${formatDay(periodEnd)}`;
    case "cancel_pending":
      return `Ends ${formatDay(periodEnd)}`;
    default:
      return null;
  }
}

/** The billing state the row shows and its date. A running no-card trial is a trial until the day it ends. */
function useShownState(paid: boolean, state: BillingState, periodEnd: number | null) {
  // module:paywall:start
  const plan = usePlan();
  if (!paid && plan.source === "trial") return { state: "trial" as const, periodEnd: plan.trialEndsAt };
  // module:paywall:end
  return { state, periodEnd };
}

/**
 * The one upgrade path, for the plan row and the trial banner: signed in,
 * the plan picker; a guest, the sign-in form first (`showSignIn`), because
 * checkout needs an account. Render `picker` where the dialog belongs.
 */
export function useUpgrade(signedIn: boolean, showSignIn: () => void) {
  const { paid } = useBilling();
  const [picking, setPicking] = useState(false);
  // The picker has done its job once the plan turns paid (a trial counts):
  // checkout ran in its own tab, and a side panel stays open behind it.
  useEffect(() => {
    if (paid) setPicking(false);
  }, [paid]);
  return {
    upgrade: () => (signedIn ? setPicking(true) : showSignIn()),
    picker: picking ? <PlanPicker onClose={() => setPicking(false)} /> : null,
  };
}

/**
 * The plan on the Account tab as one list item with one action: the paid
 * plan's name with its status chip and the date that matters, or "Free
 * plan". The 40px leading icon lines its text up with the profile above
 * it, as M3 aligns text within a list group. Guests never see it: checkout
 * needs an account, and their Account tab is the sign-in form.
 */
export default function PlanRow({ onUpgrade }: { onUpgrade: () => void }) {
  const { loading, snapshot, paid, state, isProcessing, openPortal } = useBilling();
  const shown = useShownState(paid, state, snapshot.currentPeriodEnd);
  if (!PREMIUM_ENABLED || loading) return null;

  const chip = shown.state === "free" ? null : PLAN_CHIPS[shown.state];
  const detail = planDetail(shown.state, shown.periodEnd);
  return (
    <div className="border-t border-border py-2">
      <ListItem
        leading={
          <span
            className={cn(
              "grid size-10 place-items-center rounded-full",
              chip === null ? "bg-muted text-muted-foreground" : "bg-secondary text-secondary-foreground",
            )}
          >
            <Gem aria-hidden="true" />
          </span>
        }
        headline={
          <span className="flex items-center gap-2">
            {chip === null ? "Free plan" : siteConfig.pricing.paidPlanName}
            {chip !== null && <Badge variant={chip.variant}>{chip.label}</Badge>}
          </span>
        }
        supporting={detail ?? undefined}
        wrap
        trailing={
          paid ? (
            <Button variant="outline" size="sm" disabled={isProcessing} onClick={() => void openPortal()}>
              {isProcessing ? "Processing..." : "Manage billing"}
            </Button>
          ) : (
            <Button size="sm" onClick={onUpgrade}>
              Upgrade
            </Button>
          )
        }
      />
    </div>
  );
}
