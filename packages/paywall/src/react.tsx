/**
 * Paywall UI — four pieces that all read the same background-written
 * snapshot, so they never disagree with the engine:
 *
 * - <Paywall />     the sign-in wall a signed-out user meets, in copy.ts's words
 * - <LockBadge />   a lock and "Pro" inside a control while its feature is locked
 * - <UsageMeter />  "3/5 today" and a progress line inside a control, or the credit balance
 * - <TrialBanner /> the countdown before a no-card trial ends
 *
 * The wall, LockBadge and TrialBanner say the paid plan's name ("Pro" by
 * default); <PaidPlanNameProvider> at a surface's root sets it once.
 *
 * Shadow-safe by construction: the wall is a `Modal`, a fixed-position
 * overlay in the local tree, no portals. The same markup renders in the
 * popup, the side panel and content-script shadow roots, and a popup grows
 * to fit it.
 */
import { createContext, useContext, useState, useSyncExternalStore, type ReactNode } from "react";
import { Button, DialogBody, Modal, cn } from "@extensionstart/ui";
import type { Period } from "./config";
import { daysUntil, type Access, type FeatureAccess, type Plan, type Wall } from "./evaluator";
import { paywallCopy } from "./copy";
import { accessSource, paywallSource } from "./storage";

/* ---------------- the paid plan's name ---------------- */

const PaidPlanNameContext = createContext("Pro");

/**
 * Names the paid plan in every default string of this module: the walls
 * ("Upgrade to Pro"), LockBadge, and TrialBanner. Wrap each surface
 * root once (the extension passes siteConfig.pricing.paidPlanName); without
 * a provider it is "Pro".
 */
export function PaidPlanNameProvider({ name, children }: { name: string; children: ReactNode }) {
  return <PaidPlanNameContext.Provider value={name}>{children}</PaidPlanNameContext.Provider>;
}

/** The paid plan's name from PaidPlanNameProvider ("Pro" without one). */
export function usePaidPlanName(): string {
  return useContext(PaidPlanNameContext);
}

/* ---------------- hooks ---------------- */

/** The full Access snapshot (null until the background has written one). */
function useAccess(): Access | null {
  return useSyncExternalStore(accessSource.subscribe, accessSource.getSnapshot);
}

/** The active wall for this browser profile, streamed from storage.local. */
export function usePaywall(): Wall | null {
  return useSyncExternalStore(paywallSource.subscribe, paywallSource.getSnapshot);
}

export interface PlanView extends Plan {
  /** Calendar days until a running trial ends (0 = today); null outside one. */
  daysLeft: number | null;
  loading: boolean;
}

const FREE_PLAN: Plan = { plan: "free", source: "free", trialEndsAt: null, trialNoticeAt: null, trialEnded: false };

export function usePlan(): PlanView {
  const access = useAccess();
  const plan = access ?? FREE_PLAN;
  const daysLeft =
    plan.source === "trial" && plan.trialEndsAt !== null ? Math.max(0, daysUntil(plan.trialEndsAt, Date.now())) : null;
  return { ...plan, daysLeft, loading: access === null };
}

export interface FeatureView extends FeatureAccess {
  /** Shorthand for !allowed. */
  locked: boolean;
  loading: boolean;
}

const OPEN: FeatureAccess = {
  kind: "free",
  allowed: true,
  remaining: null,
  limit: null,
  per: null,
  cost: null,
  resetsAt: null,
  reason: null,
};

/** Render-time view of one feature: `const { locked, remaining, limit } = useFeature("summarize")`. */
export function useFeature(feature: string): FeatureView {
  const access = useAccess();
  const entry = access?.features[feature] ?? OPEN;
  return { ...entry, locked: !entry.allowed, loading: access === null };
}

/* ---------------- Paywall (the sign-in wall) ---------------- */

interface PaywallProps {
  /** A wall with reason "signin": every paywall a signed-out user meets. */
  wall: Wall;
  onSignIn: () => void;
  /** The X and "Maybe later". */
  onDismiss: () => void;
  busy?: boolean;
  /** Why the last sign-in failed, shown under the wall's text. */
  error?: string | null;
  /** The product's logo at the start of the header row (Modal's `mark`). */
  mark: ReactNode;
}

/** The sign-in wall. A signed-in user's walls are the plan picker, which the app renders. */
export function Paywall({ wall, onSignIn, onDismiss, busy = false, error = null, mark }: PaywallProps) {
  const paidPlanName = usePaidPlanName();
  const { title, description, dismiss } = paywallCopy(wall, { paidPlanName });

  return (
    <Modal
      label={title}
      mark={mark}
      onClose={onDismiss}
      closeLabel={dismiss}
      busy={busy}
      action={
        <Button disabled={busy} onClick={onSignIn}>
          {busy ? "Processing..." : "Sign in"}
        </Button>
      }
    >
      <DialogBody>{description}</DialogBody>
      {error && (
        <p role="alert" className="mt-4 text-sm text-destructive">
          {error}
        </p>
      )}
    </Modal>
  );
}

/* ---------------- LockBadge ---------------- */

interface LockBadgeProps {
  feature: string;
  className?: string;
}

/**
 * A lock and the paid plan's name ("Pro") inside a control, shown only
 * while a Pro feature is locked for this user. A spent allowance or a short
 * credit balance is not a Pro lock: UsageMeter says those.
 */
export function LockBadge({ feature, className }: LockBadgeProps) {
  const { kind, locked, loading } = useFeature(feature);
  const paidPlanName = usePaidPlanName();
  if (loading || kind !== "pro" || !locked) return null;
  return (
    <span className={cn("inline-flex items-center gap-1 text-[11px] font-medium text-primary", className)}>
      <svg
        viewBox="0 0 24 24"
        className="h-3.5 w-3.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <rect x="5" y="11" width="14" height="10" rx="2" />
        <path d="M8 11V7a4 4 0 0 1 8 0v4" />
      </svg>
      {paidPlanName}
    </span>
  );
}

/* ---------------- UsageMeter ---------------- */

interface UsageMeterProps {
  /**
   * A limited or credits feature, for the right edge of the control that
   * runs it: a count ("3/5 today") plus a progress line along the control's
   * bottom edge, so give that control `relative overflow-hidden`; a credits
   * feature shows its cost per use ("1 credit"). Omit it for the credit
   * balance.
   */
  feature?: string;
  className?: string;
}

/** The allowance's period after the count: "3/5 today". */
const METER_PERIOD: Record<Period, string> = {
  day: " today",
  week: " this week",
  month: " this month",
  ever: "",
};

/** A progress track on secondary; the indicator in primary, destructive when `warn`. */
function Bar({
  label,
  value,
  max,
  warn,
  className,
}: {
  label: string;
  value: number;
  max: number;
  warn: boolean;
  className: string;
}) {
  const clamped = Math.max(0, Math.min(value, max));
  return (
    <span
      role="progressbar"
      aria-label={label}
      aria-valuenow={clamped}
      aria-valuemin={0}
      aria-valuemax={max}
      className={cn("block overflow-hidden bg-secondary", className)}
    >
      <span
        className={cn("block h-full rounded-[inherit]", warn ? "bg-destructive" : "bg-primary")}
        style={{ width: `${max > 0 ? (clamped / max) * 100 : 0}%` }}
      />
    </span>
  );
}

/**
 * What is left of a feature's allowance, or a credits feature's cost,
 * inside its control. Without a feature, the credit balance: "120 / 1,000"
 * against a monthly allowance, or "500 left" for packs alone, which have no
 * cap to measure against. Renders nothing when there is no limit to show
 * (Pro, a free feature, credits not in use). Never gate the meter itself:
 * users must always see what they are spending.
 */
export function UsageMeter({ feature, className }: UsageMeterProps) {
  const access = useAccess();

  if (feature !== undefined) {
    const view = access?.features[feature];
    if (view?.kind === "credits") {
      // The cost per use, red once the balance no longer covers it.
      if (view.cost === null) return null;
      const cost = `${view.cost} credit${view.cost === 1 ? "" : "s"}`;
      return (
        <span
          className={cn(
            "text-xs font-medium tabular-nums",
            view.allowed ? "text-muted-foreground" : "text-destructive",
            className,
          )}
          title={`${cost} per use`}
        >
          {cost}
        </span>
      );
    }
    if (!view || view.limit === null || view.remaining === null) return null;
    const left = Math.max(0, view.remaining);
    const period = view.per === null ? "" : METER_PERIOD[view.per];
    const warn = view.remaining <= 1;
    // The terse count is for the eye; the tooltip and the accessible text
    // spell the rule out.
    const spoken = `${left} of ${view.limit} free uses left${period}`;
    return (
      <>
        <span
          className={cn(
            "text-xs font-medium tabular-nums",
            warn ? "text-destructive" : "text-muted-foreground",
            className,
          )}
          title={spoken}
        >
          <span aria-hidden="true">
            {left}/{view.limit}
            {period}
          </span>
          <span className="sr-only">{spoken}</span>
        </span>
        <Bar
          label="Free uses"
          value={left}
          max={view.limit}
          warn={warn}
          className="absolute inset-x-0 bottom-0 h-[3px]"
        />
      </>
    );
  }

  if (!access?.credits) return null;
  const { remaining, allowance } = access.credits;
  const left = Math.max(0, remaining).toLocaleString();
  const warn = remaining <= 1;
  const count = (text: string) => (
    <span className={cn("font-medium tabular-nums", warn ? "text-destructive" : "text-foreground")}>{text}</span>
  );
  // Packs alone: a count, no bar. Measured against itself, a bar would sit
  // full ("400 / 400") until the balance ran out.
  if (allowance === null) {
    return (
      <div className={cn("flex items-center justify-between text-xs", className)}>
        <span className="text-muted-foreground">Credits</span>
        {count(`${left} left`)}
      </div>
    );
  }
  return (
    <div className={cn("space-y-1", className)}>
      <div className="flex items-center justify-between text-xs">
        <span className="text-muted-foreground">Credits</span>
        {count(`${left} / ${allowance.toLocaleString()}`)}
      </div>
      <Bar label="Credits" value={remaining} max={allowance} warn={warn} className="h-1 rounded-full" />
    </div>
  );
}

/* ---------------- TrialBanner ---------------- */

interface TrialBannerProps {
  /** Checkout / plans. */
  onAction: () => void;
  className?: string;
}

/**
 * Countdown from `trial.notice` days before a no-card trial ends. Dismissible
 * for the life of this surface; comes back on the next open. The trial end
 * itself is handled by the engine (features fall back to their free value,
 * nothing user-created is locked).
 */
export function TrialBanner({ onAction, className }: TrialBannerProps) {
  const plan = usePlan();
  const paidPlanName = usePaidPlanName();
  const [hidden, setHidden] = useState(false);
  if (hidden || plan.source !== "trial" || plan.daysLeft === null) return null;
  if (plan.trialNoticeAt !== null && Date.now() < plan.trialNoticeAt) return null;
  const when = plan.daysLeft === 0 ? "today" : plan.daysLeft === 1 ? "tomorrow" : `in ${plan.daysLeft} days`;

  return (
    <div
      role="status"
      className={cn(
        "flex items-center gap-2 rounded-xl bg-secondary py-2 ps-4 pe-1 text-sm text-secondary-foreground",
        className,
      )}
    >
      <span className="flex-1">
        Your {paidPlanName} trial ends <strong className="font-medium">{when}</strong>. After that, the free plan
        continues.
      </span>
      <Button size="sm" onClick={onAction}>
        Keep {paidPlanName}
      </Button>
      <Button
        variant="ghost"
        size="icon"
        aria-label="Dismiss"
        className="text-secondary-foreground"
        onClick={() => setHidden(true)}
      >
        <svg
          viewBox="0 0 24 24"
          className="size-5"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          aria-hidden="true"
        >
          <path d="M18 6 6 18M6 6l12 12" />
        </svg>
      </Button>
    </div>
  );
}
