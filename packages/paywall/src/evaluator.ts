/**
 * The pure half of the paywall: state in, verdict and wall out. No I/O and no
 * chrome APIs; definePaywall (paywall.ts) feeds it the stored state and the
 * user's identity.
 *
 * The rules:
 * 1. The plan is Pro when the user paid, or while a no-card trial runs. Pro
 *    users never see a wall, except for credits: a credit feature needs a
 *    balance on every plan, and no balance counts as an empty one.
 * 2. On the free plan, "free" features run and count; limited features run
 *    until the period's allowance is spent; Pro features are locked.
 * 3. A locked click always raises its wall (intent is never capped), and so
 *    does the use that spends the last of an allowance: that use still runs
 *    and the wall follows it, so the user hears about it when they run out,
 *    not on a later click. The prompt (the nudge) fires after N actions or N
 *    days and respects its cooldown. When a no-card trial ends, the
 *    trial-ended wall fires once on its own, whatever the prompt policy.
 * 4. Any paywall shown to a signed-out user chains to the sign-in wall first
 *    (checkout needs an account). A feature with `signin: true` walls
 *    signed-out users directly.
 * 5. Periods ("day", "week", "month") follow the user's local clock: a daily
 *    allowance resets at the user's midnight, which is what "left today" says.
 */
import type { Feature, Period, ResolvedConfig } from "./config";

export const DAY_MS = 86_400_000;

export interface PaywallState {
  installedAt: number;
  /** When the no-card trial started; null while the config has none, unset in states older than the field. */
  trialStartedAt?: number | null;
  /** Free-plan uses of free/limited features, toward the prompt threshold. */
  actions: number;
  /** Per-feature use inside the current period (limited features). */
  usage: Record<string, { count: number; periodStart: number }>;
  /** Last "Maybe later" per dismiss key (see dismissKey). */
  dismissedAt: Record<string, number>;
}

export interface Identity {
  signedIn: boolean;
  paid: boolean;
  /** Spendable credit balance; null = credits not in use. */
  credits: number | null;
  creditsAllowance: number | null;
  /** The server's trial-once flag. When true, no wall offers a card trial. */
  trialUsed?: boolean;
}

/** Why access was denied. */
export type DenyReason = "pro" | "limit" | "credits" | "signin";

export type Verdict =
  | { allowed: true; remaining: number | null; resetsAt: number | null }
  | { allowed: false; reason: DenyReason; remaining: number | null; resetsAt: number | null };

/** "trialEnded": the wall a no-card trial raises once when it ends. */
export type WallReason = "pro" | "limit" | "credits" | "signin" | "prompt" | "trialEnded";

/**
 * Where a wall was raised, stamped by the background when it publishes one:
 * a content script's tab, an extension page (popup, side panel), or the
 * engine itself (browser start, a trial that ended). The popup and side
 * panel render every wall; a page renders only its own or the engine's, and
 * none while a popup or side panel is open, so the UI is never doubled.
 */
export type WallOrigin = { kind: "tab"; tabId: number } | { kind: "hub" } | { kind: "engine" };

export interface Wall {
  reason: WallReason;
  origin?: WallOrigin;
  /** The feature that raised it (absent for the prompt and the trial-ended wall). */
  feature?: string;
  limit?: number;
  per?: Period;
  /** A card trial is configured and still available: the wall offers it. */
  trialDays?: number;
  /** The paywall this sign-in wall stands in front of. */
  chainedFrom?: Exclude<WallReason, "signin">;
}

export interface Plan {
  plan: "free" | "pro";
  source: "free" | "trial" | "paid";
  trialEndsAt: number | null;
  /** TrialBanner starts its countdown at this time. */
  trialNoticeAt: number | null;
  trialEnded: boolean;
}

/** The start of the period that contains `now`, on the user's local calendar; 0 for "ever". */
export function periodStart(per: Period, now: number): number {
  if (per === "ever") return 0;
  const d = new Date(now);
  if (per === "day") return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  if (per === "month") return new Date(d.getFullYear(), d.getMonth(), 1).getTime();
  // A week starts on Monday at local midnight.
  const sinceMonday = (d.getDay() + 6) % 7;
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() - sinceMonday).getTime();
}

/** Calendar days from `now` to `at` in the user's local time: 0 = today, 1 = tomorrow (DST-safe). */
export function daysUntil(at: number, now: number): number {
  return Math.round((periodStart("day", at) - periodStart("day", now)) / DAY_MS);
}

/** When the period that contains `now` ends (its reset time), or null for "ever". */
export function periodEnd(per: Period, now: number): number | null {
  if (per === "ever") return null;
  const d = new Date(periodStart(per, now));
  if (per === "day") return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime();
  if (per === "week") return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 7).getTime();
  return new Date(d.getFullYear(), d.getMonth() + 1, 1).getTime();
}

function usedThisPeriod(state: PaywallState, feature: Feature, now: number): number {
  const entry = state.usage[feature.id];
  if (!entry || feature.per === null) return 0;
  return entry.periodStart === periodStart(feature.per, now) ? entry.count : 0;
}

export function resolvePlan(config: ResolvedConfig, state: PaywallState, identity: Identity, now: number): Plan {
  if (identity.paid) {
    return { plan: "pro", source: "paid", trialEndsAt: null, trialNoticeAt: null, trialEnded: false };
  }
  const trial = config.trial;
  if (trial !== null && !trial.card) {
    const endsAt = (state.trialStartedAt ?? state.installedAt) + trial.days * DAY_MS;
    if (now < endsAt) {
      return {
        plan: "pro",
        source: "trial",
        trialEndsAt: endsAt,
        trialNoticeAt: endsAt - trial.notice * DAY_MS,
        trialEnded: false,
      };
    }
    return { plan: "free", source: "free", trialEndsAt: endsAt, trialNoticeAt: null, trialEnded: true };
  }
  return { plan: "free", source: "free", trialEndsAt: null, trialNoticeAt: null, trialEnded: false };
}

/** A paywall for a signed-out user becomes the sign-in wall standing in front of it. */
function chain(wall: Wall, identity: Identity): Wall {
  if (identity.signedIn || wall.reason === "signin") return wall;
  return { ...wall, reason: "signin", chainedFrom: wall.reason };
}

/** The card trial a wall may offer, to spread into it; empty when none is configured or the user already had one. */
function trialOffer(config: ResolvedConfig, identity: Identity): { trialDays: number } | Record<string, never> {
  const trial = config.trial;
  return trial !== null && trial.card && identity.trialUsed !== true ? { trialDays: trial.days } : {};
}

function isCoolingDown(config: ResolvedConfig, state: PaywallState, now: number): boolean {
  if (config.prompt === null) return false;
  // "Continue free" on the trial-ended wall starts the cooldown too, or the
  // next free use would raise the regular prompt right behind it.
  const last = Math.max(state.dismissedAt["prompt"] ?? 0, state.dismissedAt["trialEnded"] ?? 0);
  return now < last + config.prompt.cooldownMs;
}

/**
 * The nudge, if due: free plan, threshold crossed, not cooling down.
 * `force` ignores threshold and cooldown (manual open()). A no-card trial
 * that just ended raises the trial-ended wall once, whatever the prompt
 * policy says; after "Continue free" the regular prompt rules apply.
 */
export function promptWall(
  config: ResolvedConfig,
  state: PaywallState,
  identity: Identity,
  now: number,
  force = false,
): Wall | null {
  const plan = resolvePlan(config, state, identity, now);
  if (plan.plan === "pro") return null;
  const offer = trialOffer(config, identity);
  const trialJustEnded = plan.trialEnded && state.dismissedAt["trialEnded"] === undefined;
  if (trialJustEnded) return chain({ reason: "trialEnded", ...offer }, identity);
  if (!force) {
    const prompt = config.prompt;
    if (prompt === null) return null;
    if (isCoolingDown(config, state, now)) return null;
    const byActions = prompt.afterActions !== null && state.actions >= prompt.afterActions;
    const byDays = prompt.afterDays !== null && now - state.installedAt >= prompt.afterDays * DAY_MS;
    if (!byActions && !byDays) return null;
  }
  return chain({ reason: "prompt", ...offer }, identity);
}

/** The limit wall for a spent allowance: on a denied click, and riding on the use that spent it. */
function limitWall(config: ResolvedConfig, feature: Feature, identity: Identity): Wall {
  return chain(
    {
      reason: "limit",
      feature: feature.id,
      limit: feature.limit as number,
      per: feature.per as Period,
      ...trialOffer(config, identity),
    },
    identity,
  );
}

/**
 * The key a dismissal is recorded under: the wall's reason, or for a sign-in
 * wall the reason it stands in front of. The prompt cooldown and the
 * one-time trial-ended wall read these keys.
 */
export function dismissKey(wall: Wall): string {
  return wall.chainedFrom ?? wall.reason;
}

export interface AccessResult {
  verdict: Verdict;
  wall: Wall | null;
  /** State after counting (unchanged when nothing was counted). */
  state: PaywallState;
  /** Credits to consume server-side before the feature may run. */
  consume: number | null;
}

/**
 * One access to `featureId`. Counts a use when the feature runs on the free
 * plan; never counts on Pro. `peek` evaluates without counting (revalidation).
 */
export function evaluateAccess(
  config: ResolvedConfig,
  featureId: string,
  state: PaywallState,
  identity: Identity,
  now: number,
  peek = false,
): AccessResult {
  const feature = config.features[featureId];
  const allowed = (remaining: number | null, resetsAt: number | null): Verdict => ({
    allowed: true,
    remaining,
    resetsAt,
  });
  if (feature === undefined) {
    // Unregistered ids run free: a typo must never lock a feature.
    return { verdict: allowed(null, null), wall: null, state, consume: null };
  }

  if (feature.signin && !identity.signedIn) {
    return {
      verdict: { allowed: false, reason: "signin", remaining: null, resetsAt: null },
      wall: { reason: "signin", feature: feature.id },
      state,
      consume: null,
    };
  }

  const plan = resolvePlan(config, state, identity, now);

  if (feature.kind === "credits") {
    // No balance (a signed-out user, an account that never bought credits)
    // is an empty one: the credits wall, chained to sign-in when signed out.
    const balance = identity.credits ?? 0;
    if (balance < feature.credits!) {
      return {
        verdict: { allowed: false, reason: "credits", remaining: balance, resetsAt: null },
        wall: chain({ reason: "credits", feature: feature.id }, identity),
        state,
        consume: null,
      };
    }
    return { verdict: allowed(balance, null), wall: null, state, consume: peek ? null : feature.credits };
  }

  if (plan.plan === "pro") return { verdict: allowed(null, null), wall: null, state, consume: null };

  if (feature.kind === "pro") {
    return {
      verdict: { allowed: false, reason: "pro", remaining: null, resetsAt: null },
      wall: chain({ reason: "pro", feature: feature.id, ...trialOffer(config, identity) }, identity),
      state,
      consume: null,
    };
  }

  let remaining: number | null = null;
  let resetsAt: number | null = null;
  let next = state;
  if (feature.kind === "limited") {
    const per = feature.per as Period;
    const used = usedThisPeriod(state, feature, now);
    resetsAt = periodEnd(per, now);
    if (used >= (feature.limit as number)) {
      return {
        verdict: { allowed: false, reason: "limit", remaining: 0, resetsAt },
        wall: limitWall(config, feature, identity),
        state,
        consume: null,
      };
    }
    remaining = (feature.limit as number) - used - (peek ? 0 : 1);
    if (!peek) {
      next = {
        ...state,
        actions: state.actions + 1,
        usage: { ...state.usage, [feature.id]: { count: used + 1, periodStart: periodStart(per, now) } },
      };
    }
  } else if (!peek) {
    // "free": counts toward the prompt threshold.
    next = { ...state, actions: state.actions + 1 };
  }

  // The feature runs. A wall may ride along (dismissible, never blocking):
  // the limit wall when this use spent the allowance, else the prompt.
  const wall = peek
    ? null
    : remaining === 0
      ? limitWall(config, feature, identity)
      : promptWall(config, next, identity, now);
  return { verdict: allowed(remaining, resetsAt), wall, state: next, consume: null };
}

export interface FeatureAccess {
  kind: Feature["kind"];
  allowed: boolean;
  /** Uses left this period (limited) or credit balance (credits); null = unlimited. */
  remaining: number | null;
  limit: number | null;
  /** The allowance's period while `limit` applies; null otherwise. */
  per: Period | null;
  /** Credits per use for a credits feature; null otherwise. */
  cost: number | null;
  resetsAt: number | null;
  reason: DenyReason | null;
}

/** The UI snapshot the background writes to storage.local.access. */
export interface Access extends Plan {
  features: Record<string, FeatureAccess>;
  credits: { remaining: number; allowance: number | null } | null;
}

export function buildAccess(config: ResolvedConfig, state: PaywallState, identity: Identity, now: number): Access {
  const plan = resolvePlan(config, state, identity, now);
  const features: Record<string, FeatureAccess> = {};
  for (const feature of Object.values(config.features)) {
    const { verdict } = evaluateAccess(config, feature.id, state, identity, now, true);
    const limited = feature.kind === "limited" && plan.plan === "free";
    features[feature.id] = {
      kind: feature.kind,
      allowed: verdict.allowed,
      remaining: verdict.remaining,
      limit: limited ? feature.limit : null,
      per: limited ? feature.per : null,
      cost: feature.kind === "credits" ? feature.credits : null,
      resetsAt: verdict.resetsAt,
      reason: verdict.allowed ? null : verdict.reason,
    };
  }
  return {
    ...plan,
    features,
    credits: identity.credits !== null ? { remaining: identity.credits, allowance: identity.creditsAllowance } : null,
  };
}

export const EMPTY_STATE: Omit<PaywallState, "installedAt"> = {
  actions: 0,
  usage: {},
  dismissedAt: {},
};
