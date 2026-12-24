/**
 * The paywall config: three questions in one object.
 *
 *   definePaywall({
 *     features: { highlight: "free", summarize: { free: 5, per: "day" }, "export-pdf": "pro" },
 *     trial:    { days: 14 },                                   // or false
 *     prompt:   { after: { actions: 10, days: 3 }, cooldown: "1d" }, // or "first-run" | false
 *   })
 *
 * 1. `features`: what is free and what is paid. List every feature id you
 *    gate, each with its own free allowance.
 * 2. `trial`: the paid plan for a while. Without a card by default (N days
 *    from install); with `card: true` the trial starts at checkout instead.
 * 3. `prompt`: when to nudge. A click on a locked feature always raises the
 *    wall, and so does the use that spends an allowance; the prompt is the
 *    extra ask once the product has shown its value.
 *
 * Every wall can be closed ("Maybe later" or the X), and closing the prompt
 * starts its cooldown. resolveConfig enforces a store-policy guard: a
 * product with no free feature must set `paidOnly: true`, and
 * prep-store-submission then requires the paid disclosure in the store
 * listing.
 */

export type Period = "day" | "week" | "month" | "ever";

interface FeatureOptions {
  /** Needs an account (sync, cloud): the sign-in wall comes first. */
  signin?: boolean;
}

/**
 * - `"free"`: never gated; each use counts toward the prompt.
 * - `"pro"` / `{ pro: true }`: paid plan only; a click raises the wall (reason "pro").
 * - `{ free: N, per }`: N free uses per period, unlimited on the paid plan (reason "limit").
 * - `{ credits: N }`: spends N server-metered credits per use, on any plan (reason "credits").
 */
export type FeatureRule =
  | "free"
  | "pro"
  | ({ pro: true } & FeatureOptions)
  | ({ free: number; per: Period } & FeatureOptions)
  | ({ credits: number } & FeatureOptions);

export interface TrialConfig {
  /** Days of the full paid plan. */
  days: number;
  /** Trial starts at checkout (card collected) instead of at install. @default false */
  card?: boolean;
  /** Days before the end when TrialBanner starts the countdown. @default 3 */
  notice?: number;
}

export interface PromptConfig {
  /** Show the upgrade prompt after this many actions or days, whichever comes first. */
  after?: { actions?: number; days?: number };
  /** The quiet period after the prompt is closed: "30m", "12h", "1d", "7d". @default "1d" */
  cooldown?: string;
}

/** paywall.config.ts registers your feature ids here, so a typo in useFeature or a badge fails to compile. */
// eslint-disable-next-line @typescript-eslint/no-empty-object-type -- filled by declaration merging
export interface Register {}
export type FeatureId = Register extends { featureId: infer Id extends string } ? Id : string;

export interface PaywallConfig<Id extends string = string> {
  features: Record<Id, FeatureRule>;
  /** @default false (no trial) */
  trial?: TrialConfig | false;
  /**
   * `"first-run"`: the offer shows from the first session (dismissible).
   * An object: after N actions or N days. `false` or omitted: no nudge, so
   * walls come only from locked clicks, spent allowances, the end of a
   * no-card trial, or `open()`.
   */
  prompt?: PromptConfig | "first-run" | false;
  /** No free plan at all: allowed, but the store listing must say so. */
  paidOnly?: boolean;
}

// What resolveConfig returns, the shape the evaluator reads.

export type FeatureKind = "free" | "pro" | "limited" | "credits";

export interface Feature {
  id: string;
  kind: FeatureKind;
  /** limited: free uses per period. */
  limit: number | null;
  per: Period | null;
  /** credits: cost per use. */
  credits: number | null;
  signin: boolean;
}

export interface ResolvedTrial {
  days: number;
  card: boolean;
  notice: number;
}

export interface ResolvedPrompt {
  afterActions: number | null;
  afterDays: number | null;
  cooldownMs: number;
}

export interface ResolvedConfig {
  features: Record<string, Feature>;
  trial: ResolvedTrial | null;
  prompt: ResolvedPrompt | null;
  paidOnly: boolean;
}

const DURATION_UNITS: Record<string, number> = {
  m: 60_000,
  h: 3_600_000,
  d: 86_400_000,
};

/** "30m", "12h", "1d" or "7d" in milliseconds. */
function parseDuration(value: string): number {
  const match = /^(\d+)([mhd])$/.exec(value.trim());
  if (!match) throw new Error(`[paywall] bad duration "${value}" (use e.g. "30m", "12h", "1d")`);
  return Number(match[1]) * (DURATION_UNITS[match[2] as string] as number);
}

function isPositiveInt(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0;
}

function resolveFeature(id: string, rule: FeatureRule): Feature {
  const base = { id, limit: null, per: null, credits: null, signin: false };
  if (rule === "free") return { ...base, kind: "free" };
  if (rule === "pro") return { ...base, kind: "pro" };
  if (typeof rule !== "object" || rule === null) {
    throw new Error(`[paywall] feature "${id}": unknown rule ${String(rule)}`);
  }
  const options = { signin: rule.signin === true };
  if ("free" in rule) {
    if (!isPositiveInt(rule.free)) throw new Error(`[paywall] feature "${id}": free must be a positive integer`);
    if (!["day", "week", "month", "ever"].includes(rule.per)) {
      throw new Error(`[paywall] feature "${id}": per must be "day" | "week" | "month" | "ever"`);
    }
    return { ...base, ...options, kind: "limited", limit: rule.free, per: rule.per };
  }
  if ("credits" in rule) {
    if (!isPositiveInt(rule.credits)) throw new Error(`[paywall] feature "${id}": credits must be a positive integer`);
    return { ...base, ...options, kind: "credits", credits: rule.credits };
  }
  if ("pro" in rule && rule.pro === true) return { ...base, ...options, kind: "pro" };
  throw new Error(`[paywall] feature "${id}": unknown rule shape`);
}

/** The card trial's days (a trial that starts at checkout), for the plan picker; 0 without one. */
export function cardTrialDays(config: PaywallConfig): number {
  const trial = config.trial;
  return trial !== undefined && trial !== false && trial.card === true ? trial.days : 0;
}

/**
 * Validates and normalizes the config. Throws on anything the engine cannot
 * honor, including a product with no free path that does not set `paidOnly`.
 */
export function resolveConfig(config: PaywallConfig): ResolvedConfig {
  const ids = Object.keys(config.features ?? {});
  if (ids.length === 0) throw new Error("[paywall] features: list at least one feature");
  const features: Record<string, Feature> = {};
  for (const id of ids) features[id] = resolveFeature(id, config.features[id] as FeatureRule);

  const paidOnly = config.paidOnly === true;
  const hasFreePath = ids.some((id) => features[id]?.kind === "free" || features[id]?.kind === "limited");
  if (!hasFreePath && !paidOnly) {
    throw new Error(
      "[paywall] no free or limited feature: core functionality must work before the wall. If the whole product is paid, set paidOnly: true and disclose it in the store listing.",
    );
  }

  let trial: ResolvedTrial | null = null;
  if (config.trial !== undefined && config.trial !== false) {
    if (!isPositiveInt(config.trial.days)) throw new Error("[paywall] trial.days must be a positive integer");
    const notice = config.trial.notice ?? Math.min(3, config.trial.days);
    if (!Number.isInteger(notice) || notice < 0 || notice > config.trial.days) {
      throw new Error("[paywall] trial.notice must be between 0 and trial.days");
    }
    trial = { days: config.trial.days, card: config.trial.card === true, notice };
  }

  let prompt: ResolvedPrompt | null = null;
  if (config.prompt === "first-run") {
    prompt = { afterActions: 0, afterDays: 0, cooldownMs: parseDuration("1d") };
  } else if (config.prompt !== undefined && config.prompt !== false) {
    const after = config.prompt.after ?? {};
    const afterActions = after.actions ?? null;
    const afterDays = after.days ?? null;
    if (afterActions === null && afterDays === null) {
      throw new Error('[paywall] prompt.after needs actions and/or days (or use "first-run" / false)');
    }
    if (afterActions !== null && (!Number.isInteger(afterActions) || afterActions < 0)) {
      throw new Error("[paywall] prompt.after.actions must be a non-negative integer");
    }
    if (afterDays !== null && (!Number.isInteger(afterDays) || afterDays < 0)) {
      throw new Error("[paywall] prompt.after.days must be a non-negative integer");
    }
    prompt = { afterActions, afterDays, cooldownMs: parseDuration(config.prompt.cooldown ?? "1d") };
  }

  return { features, trial, prompt, paidOnly };
}
