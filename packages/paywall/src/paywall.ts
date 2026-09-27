/**
 * definePaywall, the paywall engine in the background. It keeps usage and
 * dismissals in chrome.storage.local (through defineStore, so they survive
 * service-worker restarts) and runs the pure evaluator over them.
 *
 *   const paywall = definePaywall(paywallConfig, {
 *     getIdentity: () => ({ signedIn, paid, credits, creditsAllowance }),
 *     consumeCredits: (feature, amount) => backend call,
 *   });
 *   const { verdict, wall } = await paywall.access("export-pdf");
 *
 * Call definePaywall at the top level of the service worker: its store
 * registers a storage.onChanged listener when it is created.
 */
import { defineStore } from "@extensionstart/core-ext";
import { resolveConfig, type PaywallConfig, type ResolvedConfig } from "./config";
import {
  buildAccess,
  dismissKey,
  evaluateAccess,
  promptWall,
  resolvePlan,
  EMPTY_STATE,
  type Access,
  type Identity,
  type PaywallState,
  type Verdict,
  type Wall,
} from "./evaluator";

/** The chrome.storage.local key of the engine's state (usage, dismissals, install time). */
export const PAYWALL_STATE_KEY = "paywallState";

export interface ConsumeResult {
  ok: boolean;
  /** The fresh balance when the server answered; null when it could not be reached. */
  balance: number | null;
}

export interface PaywallOptions {
  /** The user's auth and entitlement state, read on every evaluation. Defaults to signed out and unpaid. */
  getIdentity?: () => Identity | Promise<Identity>;
  /** The server-side credit decrement for `{ credits: N }` features. Required when any feature uses credits. */
  consumeCredits?: (feature: string, amount: number) => Promise<ConsumeResult>;
  /**
   * false: nothing is gated and no wall can fire (WXT_PREMIUM=false builds).
   * @default true
   */
  enabled?: boolean;
  /** The clock, injectable for tests. @default Date.now */
  now?: () => number;
}

export interface AccessOutcome {
  verdict: Verdict;
  wall: Wall | null;
}

export interface Paywall {
  /** Resolves once the state is loaded and the install time is stamped. */
  readonly ready: Promise<void>;
  /**
   * Checks, counts, and (for a credit feature) consumes on the server, in one
   * call, before the feature runs. `wall` is the wall to show, if any; it can
   * come with an allowed verdict (the use that spent the allowance).
   */
  access(feature: string): Promise<AccessOutcome>;
  /** Re-evaluates the prompt on browser start, since day thresholds and trial ends pass while the browser is closed. */
  sessionStart(): Promise<Wall | null>;
  /** Raises the upgrade prompt now, ignoring thresholds and cooldown. */
  open(): Promise<Wall | null>;
  /**
   * Records "Maybe later" or the X. Closing the prompt or the trial-ended wall
   * starts the prompt cooldown; a locked feature's wall still shows on its next click.
   */
  dismiss(wall: Wall): Promise<void>;
  /** The wall as it applies after an auth or entitlement change, or null when it no longer applies. */
  revalidate(wall: Wall): Promise<Wall | null>;
  /** The UI snapshot: plan, trial, per-feature access, credits. */
  snapshot(): Promise<Access>;
  /** For development: wipes local counters and dismissals. Server-side usage is untouched. */
  reset(): Promise<void>;
}

const NOBODY: Identity = { signedIn: false, paid: false, credits: null, creditsAllowance: null };

export function definePaywall(config: PaywallConfig, options: PaywallOptions = {}): Paywall {
  const resolved: ResolvedConfig = resolveConfig(config);
  const enabled = options.enabled !== false;
  const now = options.now ?? Date.now;
  const getIdentity = options.getIdentity ?? (() => NOBODY);

  const store = defineStore<PaywallState>({
    key: PAYWALL_STATE_KEY,
    area: "local",
    // 0 only until `ready` stamps the install time.
    defaults: { installedAt: 0, ...EMPTY_STATE },
  });

  const ready = store.ready.then(async () => {
    if (store.get().installedAt === 0) await store.set({ installedAt: now() });
  });

  const identityOrPro = async (): Promise<Identity> =>
    enabled ? getIdentity() : { ...NOBODY, signedIn: true, paid: true };

  return {
    ready,

    async access(feature) {
      await ready;
      const identity = await identityOrPro();
      const state = store.get();
      const result = evaluateAccess(resolved, feature, state, identity, now());
      if (result.state !== state) await store.set({ ...result.state });

      if (result.consume !== null) {
        const consumer = options.consumeCredits;
        if (consumer === undefined) {
          throw new Error(`[paywall] feature "${feature}" uses credits but no consumeCredits() was provided`);
        }
        const consumed = await consumer(feature, result.consume);
        // The server's fresh balance decides the wall (and its sign-in chain).
        const fresh =
          consumed.balance === null
            ? null
            : evaluateAccess(resolved, feature, state, { ...identity, credits: consumed.balance }, now(), true);
        if (consumed.ok) {
          // The use that spent the last credits runs, and the out-of-credits
          // wall follows it (the same rule as a spent allowance).
          return { verdict: { allowed: true, remaining: consumed.balance, resetsAt: null }, wall: fresh?.wall ?? null };
        }
        if (fresh === null) {
          return { verdict: { allowed: false, reason: "offline", remaining: null, resetsAt: null }, wall: null };
        }
        return { verdict: fresh.verdict, wall: fresh.wall };
      }
      return { verdict: result.verdict, wall: result.wall };
    },

    async sessionStart() {
      await ready;
      return promptWall(resolved, store.get(), await identityOrPro(), now());
    },

    async open() {
      await ready;
      return promptWall(resolved, store.get(), await identityOrPro(), now(), true);
    },

    async dismiss(wall) {
      await ready;
      const state = store.get();
      await store.set({ dismissedAt: { ...state.dismissedAt, [dismissKey(wall)]: now() } });
    },

    async revalidate(wall) {
      await ready;
      const identity = await identityOrPro();
      const state = store.get();
      const reason = wall.chainedFrom ?? wall.reason;
      if (reason === "signin") {
        // The feature itself needs an account (`signin: true`).
        return identity.signedIn ? null : wall;
      }
      if (reason === "prompt" || reason === "trialEnded") {
        return resolvePlan(resolved, state, identity, now()).plan === "pro"
          ? null
          : promptWall(resolved, state, identity, now(), true);
      }
      if (wall.feature === undefined) return null;
      return evaluateAccess(resolved, wall.feature, state, identity, now(), true).wall;
    },

    async snapshot() {
      await ready;
      return buildAccess(resolved, store.get(), await identityOrPro(), now());
    },

    async reset() {
      await ready;
      await store.set({ installedAt: now(), ...EMPTY_STATE });
    },
  };
}
