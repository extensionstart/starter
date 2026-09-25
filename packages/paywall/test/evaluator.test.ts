import { describe, expect, it } from "vitest";
import { resolveConfig, type PaywallConfig } from "../src/config";
import {
  buildAccess,
  daysUntil,
  evaluateAccess,
  periodEnd,
  periodStart,
  promptWall,
  resolvePlan,
  DAY_MS,
  EMPTY_STATE,
  type Identity,
  type PaywallState,
} from "../src/evaluator";

// 2023-11-14T22:13:20Z, a Tuesday.
const NOW = 1_700_000_000_000;

const GUEST: Identity = { signedIn: false, paid: false, credits: null, creditsAllowance: null };
const MEMBER: Identity = { ...GUEST, signedIn: true };
const PRO: Identity = { ...MEMBER, paid: true };

const FREEMIUM: PaywallConfig = {
  features: {
    highlight: "free",
    summarize: { free: 2, per: "day" },
    "export-pdf": "pro",
    sync: { pro: true, signin: true },
    "ai-image": { credits: 5 },
  },
  prompt: { after: { actions: 3, days: 30 }, cooldown: "1d" },
};

function state(overrides: Partial<PaywallState> = {}): PaywallState {
  return { installedAt: NOW, ...EMPTY_STATE, ...overrides };
}

describe("periods", () => {
  // Boundaries follow the user's local clock: "left today" resets at their midnight.
  const local = (y: number, m: number, d: number) => new Date(y, m, d).getTime();
  // A local Wednesday afternoon in any timezone.
  const WED = new Date(2023, 10, 15, 14, 30).getTime();

  it("day/week/month boundaries are local calendar boundaries", () => {
    expect(periodStart("day", WED)).toBe(local(2023, 10, 15));
    expect(periodEnd("day", WED)).toBe(local(2023, 10, 16));
    expect(periodStart("week", WED)).toBe(local(2023, 10, 13)); // Monday
    expect(periodEnd("week", WED)).toBe(local(2023, 10, 20));
    expect(periodStart("month", WED)).toBe(local(2023, 10, 1));
    expect(periodEnd("month", WED)).toBe(local(2023, 11, 1));
    expect(periodStart("ever", WED)).toBe(0);
    expect(periodEnd("ever", WED)).toBeNull();
  });

  it("a Monday belongs to its own week and a Sunday to the week before it", () => {
    expect(periodStart("week", new Date(2023, 10, 13, 9).getTime())).toBe(local(2023, 10, 13));
    expect(periodStart("week", new Date(2023, 10, 19, 23).getTime())).toBe(local(2023, 10, 13));
  });
});

describe("resolvePlan", () => {
  it("paid is Pro; nothing else is without a trial", () => {
    const config = resolveConfig(FREEMIUM);
    expect(resolvePlan(config, state(), PRO, NOW)).toMatchObject({ plan: "pro", source: "paid" });
    expect(resolvePlan(config, state(), MEMBER, NOW)).toMatchObject({ plan: "free", source: "free" });
  });

  it("a no-card trial is Pro until it ends, then free with trialEnded", () => {
    const config = resolveConfig({ ...FREEMIUM, trial: { days: 14, notice: 3 } });
    const during = resolvePlan(config, state(), GUEST, NOW + 13 * DAY_MS);
    expect(during).toMatchObject({ plan: "pro", source: "trial", trialEnded: false });
    expect(during.trialEndsAt).toBe(NOW + 14 * DAY_MS);
    expect(during.trialNoticeAt).toBe(NOW + 11 * DAY_MS);
    const after = resolvePlan(config, state(), GUEST, NOW + 14 * DAY_MS);
    expect(after).toMatchObject({ plan: "free", source: "free", trialEnded: true });
  });

  it("a card trial does not open Pro on the client", () => {
    const config = resolveConfig({ ...FREEMIUM, trial: { days: 7, card: true } });
    expect(resolvePlan(config, state(), GUEST, NOW).plan).toBe("free");
  });
});

describe("evaluateAccess", () => {
  const config = resolveConfig(FREEMIUM);

  it("free features run, count toward the prompt, and never wall by themselves", () => {
    const result = evaluateAccess(config, "highlight", state(), GUEST, NOW);
    expect(result.verdict).toEqual({ allowed: true, remaining: null, resetsAt: null });
    expect(result.wall).toBeNull();
    expect(result.state.actions).toBe(1);
    expect(result.state.usage["highlight"]).toBeUndefined(); // free features only count toward the prompt
  });

  it("unknown ids run free without counting", () => {
    const before = state();
    const result = evaluateAccess(config, "typo", before, GUEST, NOW);
    expect(result.verdict.allowed).toBe(true);
    expect(result.state).toBe(before);
  });

  it("limited features run until the period allowance is spent, then wall with the reset time", () => {
    let s = state();
    const first = evaluateAccess(config, "summarize", s, MEMBER, NOW);
    expect(first.verdict).toEqual({ allowed: true, remaining: 1, resetsAt: periodEnd("day", NOW) });
    expect(first.wall).toBeNull();
    s = first.state;
    // The use that spends the allowance runs, and the limit wall follows it.
    const second = evaluateAccess(config, "summarize", s, MEMBER, NOW);
    expect(second.verdict).toMatchObject({ allowed: true, remaining: 0 });
    expect(second.wall).toMatchObject({
      reason: "limit",
      feature: "summarize",
      limit: 2,
      per: "day",
    });
    s = second.state;
    const third = evaluateAccess(config, "summarize", s, MEMBER, NOW);
    expect(third.verdict).toMatchObject({ allowed: false, reason: "limit", remaining: 0 });
    expect(third.wall).toMatchObject({ reason: "limit", feature: "summarize", limit: 2 });
    expect(third.state).toBe(s); // nothing counted on a denial

    // Next day: the allowance is back.
    const tomorrow = evaluateAccess(config, "summarize", s, MEMBER, NOW + DAY_MS);
    expect(tomorrow.verdict).toMatchObject({ allowed: true, remaining: 1 });
  });

  it("Pro features lock on the free plan and open on Pro", () => {
    const locked = evaluateAccess(config, "export-pdf", state(), MEMBER, NOW);
    expect(locked.verdict).toMatchObject({ allowed: false, reason: "pro" });
    expect(locked.wall).toMatchObject({ reason: "pro", feature: "export-pdf" });
    const open = evaluateAccess(config, "export-pdf", state(), PRO, NOW);
    expect(open.verdict.allowed).toBe(true);
    expect(open.state.actions).toBe(0); // Pro uses never count
  });

  it("chains any paywall to sign-in for signed-out users", () => {
    const result = evaluateAccess(config, "export-pdf", state(), GUEST, NOW);
    expect(result.verdict).toMatchObject({ allowed: false, reason: "pro" });
    expect(result.wall).toMatchObject({ reason: "signin", chainedFrom: "pro", feature: "export-pdf" });
    // The wall after a guest's last free use too.
    const once = evaluateAccess(config, "summarize", state(), GUEST, NOW).state;
    const last = evaluateAccess(config, "summarize", once, GUEST, NOW);
    expect(last.verdict).toMatchObject({ allowed: true, remaining: 0 });
    expect(last.wall).toMatchObject({ reason: "signin", chainedFrom: "limit", feature: "summarize" });
  });

  it("signin: true walls signed-out users directly, even on Pro features they could not use anyway", () => {
    const result = evaluateAccess(config, "sync", state(), GUEST, NOW);
    expect(result.verdict).toMatchObject({ allowed: false, reason: "signin" });
    expect(result.wall).toMatchObject({ reason: "signin", feature: "sync" });
    expect(result.wall?.chainedFrom).toBeUndefined();
  });

  it("credit features ask the shell to consume, and wall when the balance is short", () => {
    const consume = evaluateAccess(config, "ai-image", state(), { ...MEMBER, credits: 20 }, NOW);
    expect(consume.consume).toBe(5);
    expect(consume.verdict.allowed).toBe(true);
    const short = evaluateAccess(config, "ai-image", state(), { ...MEMBER, credits: 3 }, NOW);
    expect(short.verdict).toMatchObject({ allowed: false, reason: "credits", remaining: 3 });
    expect(short.wall).toMatchObject({ reason: "credits" });
    // Paid users with an empty balance still hit the top-up wall.
    const paidEmpty = evaluateAccess(config, "ai-image", state(), { ...PRO, credits: 0 }, NOW);
    expect(paidEmpty.wall).toMatchObject({ reason: "credits" });
  });

  it("no balance is an empty one: an account that never bought credits gets the credits wall", () => {
    const member = evaluateAccess(config, "ai-image", state(), MEMBER, NOW);
    expect(member.verdict).toMatchObject({ allowed: false, reason: "credits", remaining: 0 });
    expect(member.wall).toMatchObject({ reason: "credits", feature: "ai-image" });
    expect(member.consume).toBeNull();
    expect(evaluateAccess(config, "ai-image", state(), PRO, NOW).wall).toMatchObject({ reason: "credits" });
    // Signed out: the sign-in step first, standing in front of the credits wall.
    const guest = evaluateAccess(config, "ai-image", state(), GUEST, NOW);
    expect(guest.verdict).toMatchObject({ allowed: false, reason: "credits" });
    expect(guest.wall).toMatchObject({ reason: "signin", chainedFrom: "credits", feature: "ai-image" });
  });

  it("peek evaluates without counting", () => {
    const result = evaluateAccess(config, "summarize", state(), MEMBER, NOW, true);
    expect(result.verdict).toMatchObject({ allowed: true, remaining: 2 });
    expect(result.state.actions).toBe(0);
    expect(result.wall).toBeNull();
  });

  it("the trial opens Pro and limited features; they lock again after it", () => {
    const withTrial = resolveConfig({ ...FREEMIUM, trial: { days: 7 } });
    expect(evaluateAccess(withTrial, "export-pdf", state(), MEMBER, NOW).verdict.allowed).toBe(true);
    expect(evaluateAccess(withTrial, "summarize", state(), MEMBER, NOW).verdict.remaining).toBeNull();
    const after = evaluateAccess(withTrial, "export-pdf", state(), MEMBER, NOW + 7 * DAY_MS);
    expect(after.verdict).toMatchObject({ allowed: false, reason: "pro" });
    expect(after.wall).toMatchObject({ reason: "pro" });
  });
});

describe("prompt", () => {
  const config = resolveConfig(FREEMIUM);

  it("fires after N free actions, dismissible, and rides along with the allowed verdict", () => {
    let s = state();
    for (let i = 0; i < 2; i++) {
      const r = evaluateAccess(config, "highlight", s, MEMBER, NOW);
      expect(r.wall).toBeNull();
      s = r.state;
    }
    const third = evaluateAccess(config, "highlight", s, MEMBER, NOW);
    expect(third.verdict.allowed).toBe(true);
    expect(third.wall).toEqual({ reason: "prompt" });
  });

  it("fires after N days at session start, chained to sign-in for guests", () => {
    expect(promptWall(config, state(), GUEST, NOW)).toBeNull();
    const later = promptWall(config, state(), GUEST, NOW + 30 * DAY_MS);
    expect(later).toMatchObject({ reason: "signin", chainedFrom: "prompt" });
  });

  it("respects the cooldown after a dismissal, then returns", () => {
    const s = state({ actions: 10, dismissedAt: { prompt: NOW } });
    expect(promptWall(config, s, MEMBER, NOW + 60_000)).toBeNull();
    expect(promptWall(config, s, MEMBER, NOW + DAY_MS + 1)).toMatchObject({ reason: "prompt" });
  });

  it('"Continue free" on the trial-ended wall starts the prompt cooldown too', () => {
    const mixed = resolveConfig({
      features: { a: "free", b: "pro" },
      trial: { days: 7 },
      prompt: { after: { days: 3 } },
    });
    const ended = NOW + 7 * DAY_MS;
    const dismissed = state({ dismissedAt: { trialEnded: ended } });
    // One minute later a free use must not raise "Upgrade to Pro" right behind it.
    expect(promptWall(mixed, dismissed, MEMBER, ended + 60_000)).toBeNull();
    expect(promptWall(mixed, dismissed, MEMBER, ended + DAY_MS + 1)).toMatchObject({
      reason: "prompt",
    });
  });

  it("never fires on Pro, and force ignores thresholds and cooldown", () => {
    expect(promptWall(config, state({ actions: 99 }), PRO, NOW)).toBeNull();
    expect(promptWall(config, state({ dismissedAt: { prompt: NOW } }), MEMBER, NOW, true)).toMatchObject({
      reason: "prompt",
    });
  });

  it("a no-card trial that ended raises the trial-ended wall once, whatever the prompt policy", () => {
    const quiet = resolveConfig({ features: { a: "free", b: "pro" }, trial: { days: 7 }, prompt: false });
    expect(promptWall(quiet, state(), MEMBER, NOW + 6 * DAY_MS)).toBeNull(); // still Pro
    const ended = promptWall(quiet, state(), MEMBER, NOW + 7 * DAY_MS);
    expect(ended).toEqual({ reason: "trialEnded" });
    // "Continue free" records the trialEnded key; nothing nudges again.
    const seen = state({ dismissedAt: { trialEnded: NOW + 7 * DAY_MS } });
    expect(promptWall(quiet, seen, MEMBER, NOW + 8 * DAY_MS)).toBeNull();
    // With a prompt policy, later nudges are plain prompts, not "trial ended" again.
    const nudging = resolveConfig({
      features: { a: "free", b: "pro" },
      trial: { days: 7 },
      prompt: { after: { days: 0 } },
    });
    expect(promptWall(nudging, seen, MEMBER, NOW + 8 * DAY_MS)).toMatchObject({ reason: "prompt" });
    // Manual open() while the trial-ended wall is still unseen keeps that copy.
    expect(promptWall(quiet, state(), MEMBER, NOW + 7 * DAY_MS, true)).toMatchObject({ reason: "trialEnded" });
  });

  it("a card trial on offer rides on every paywall until the server says it was used", () => {
    const card = resolveConfig({
      features: { a: "free", b: "pro", c: { free: 1, per: "day" } },
      trial: { days: 14, card: true },
      prompt: "first-run",
    });
    expect(promptWall(card, state(), MEMBER, NOW)).toMatchObject({ reason: "prompt", trialDays: 14 });
    expect(evaluateAccess(card, "b", state(), MEMBER, NOW).wall).toMatchObject({ reason: "pro", trialDays: 14 });
    const spent = evaluateAccess(card, "c", state(), MEMBER, NOW).state;
    expect(evaluateAccess(card, "c", spent, MEMBER, NOW).wall).toMatchObject({
      reason: "limit",
      per: "day",
      trialDays: 14,
    });
    // Used once: no offer, and a signed-out chain keeps the wall's details.
    expect(promptWall(card, state(), { ...MEMBER, trialUsed: true }, NOW)?.trialDays).toBeUndefined();
    expect(evaluateAccess(card, "b", state(), GUEST, NOW).wall).toMatchObject({
      reason: "signin",
      chainedFrom: "pro",
      trialDays: 14,
    });
  });

  it("first-run fires from the first evaluation; after a trial it is the trial-ended wall first", () => {
    const firstRun = resolveConfig({ features: { a: "free" }, prompt: "first-run" });
    expect(promptWall(firstRun, state(), MEMBER, NOW)).toMatchObject({ reason: "prompt" });
    const trial = resolveConfig({ features: { a: "free" }, trial: { days: 7 }, prompt: { after: { days: 0 } } });
    expect(promptWall(trial, state(), MEMBER, NOW)).toBeNull(); // Pro during the trial
    expect(promptWall(trial, state(), MEMBER, NOW + 7 * DAY_MS)).toMatchObject({ reason: "trialEnded" });
  });

  it("prompt: false means no nudge: walls come from locked clicks and spent allowances", () => {
    const quiet = resolveConfig({ features: { a: "free", b: "pro", c: { free: 1, per: "ever" } }, prompt: false });
    expect(promptWall(quiet, state({ actions: 100 }), MEMBER, NOW + 100 * DAY_MS)).toBeNull();
    expect(evaluateAccess(quiet, "a", state({ actions: 100 }), MEMBER, NOW).wall).toBeNull();
    expect(evaluateAccess(quiet, "b", state(), MEMBER, NOW).wall).toMatchObject({ reason: "pro" });
    expect(evaluateAccess(quiet, "c", state(), MEMBER, NOW).wall).toMatchObject({ reason: "limit", per: "ever" });
  });

  it("a spent allowance walls ahead of a prompt that is due on the same use", () => {
    // Two actions in: the next use crosses the prompt threshold (3).
    const due = state({ actions: 2 });
    const first = evaluateAccess(config, "summarize", due, MEMBER, NOW);
    expect(first.wall).toMatchObject({ reason: "prompt" });
    const second = evaluateAccess(config, "summarize", first.state, MEMBER, NOW);
    expect(second.wall).toMatchObject({ reason: "limit", feature: "summarize" });
  });
});

describe("buildAccess", () => {
  it("summarizes plan, features, and credits for the UI without counting", () => {
    const config = resolveConfig(FREEMIUM);
    const access = buildAccess(
      config,
      state({ usage: { summarize: { count: 1, periodStart: periodStart("day", NOW) } } }),
      { ...MEMBER, credits: 40, creditsAllowance: 100 },
      NOW,
    );
    expect(access.plan).toBe("free");
    expect(access.features["highlight"]).toMatchObject({ kind: "free", allowed: true, limit: null });
    expect(access.features["summarize"]).toMatchObject({
      kind: "limited",
      allowed: true,
      remaining: 1,
      limit: 2,
      per: "day",
    });
    expect(access.features["export-pdf"]).toMatchObject({ kind: "pro", allowed: false, reason: "pro" });
    expect(access.features["sync"]).toMatchObject({ allowed: false, reason: "pro" });
    expect(access.features["ai-image"]).toMatchObject({ kind: "credits", allowed: true, remaining: 40 });
    expect(access.credits).toEqual({ remaining: 40, allowance: 100 });
  });

  it("on Pro every non-credit feature is allowed and limits disappear", () => {
    const access = buildAccess(resolveConfig(FREEMIUM), state(), PRO, NOW);
    const { "ai-image": credits, ...rest } = access.features;
    expect(Object.values(rest).every((f) => f.allowed)).toBe(true);
    expect(credits).toMatchObject({ allowed: false, reason: "credits" }); // credits need a balance on every plan
    expect(access.features["summarize"]).toMatchObject({ limit: null, per: null });
  });
});

describe("daysUntil", () => {
  it("counts local calendar days, not 24-hour spans", () => {
    const at = (d: number, h: number) => new Date(2023, 8, d, h).getTime();
    // A trial ending Sep 15 at 10:00 ends "today" that morning, "tomorrow" the day before.
    expect(daysUntil(at(15, 10), at(15, 8))).toBe(0);
    expect(daysUntil(at(15, 10), at(14, 9))).toBe(1);
    expect(daysUntil(at(15, 10), at(14, 23))).toBe(1);
    expect(daysUntil(at(15, 10), at(12, 11))).toBe(3);
  });
});
