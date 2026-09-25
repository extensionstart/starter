/**
 * Entitlement application — pure state transitions, the deltas every
 * provider's webhook mapping builds, and the webhook-processing
 * orchestration over the store/claims ports.
 *
 * Guarantees:
 * - webhook-only writes: this module is the single writer of customers/{uid};
 * - idempotent: event-id dedupe skips replays. The dedupe marker commits
 *   with the entitlement writes (EntitlementStore.applyEvent), so a crash
 *   cannot leave a relative credit grant applied and unmarked; a replay
 *   re-mirrors the claims a failure may have cut short;
 * - stale-event guard: a status-bearing delta older than the doc's updatedAt
 *   is ignored (providers deliver events out of order under retry). Patches
 *   that carry no status fields (customerId link, credit ops) are
 *   clock-neutral — they never advance updatedAt, so they cannot shadow the
 *   subscription events they race with;
 * - claims mirror: `paid` is copied to custom claims after every write, so
 *   gated checks read the ID token without a Firestore round-trip.
 */
import { applyCredits } from "./credits.js";
import {
  DEFAULT_ENTITLEMENTS,
  type ClaimsWriter,
  type EntitlementDelta,
  type EntitlementDoc,
  type EntitlementStatus,
  type EntitlementStore,
  type EventWrite,
  type WebhookResult,
} from "./types.js";

const PAID_STATUSES: ReadonlySet<EntitlementStatus> = new Set([
  "trialing",
  "active",
  "past_due", // grace period — access retained while the provider retries payment
  "lifetime",
]);

export function isPaidStatus(status: EntitlementStatus | null): boolean {
  return status !== null && PAID_STATUSES.has(status);
}

/**
 * A provider's subscription status as the kit's. Stripe and Polar use all
 * of these names, Paddle a subset. Anything else (Stripe's and Polar's
 * `incomplete`: checkout not finished) is undefined, and changes nothing.
 */
const SUBSCRIPTION_STATUSES: Record<string, EntitlementStatus> = {
  trialing: "trialing",
  active: "active",
  past_due: "past_due",
  canceled: "canceled",
  unpaid: "canceled",
  incomplete_expired: "canceled",
  paused: "canceled",
};

export function subscriptionStatus(status: unknown): EntitlementStatus | undefined {
  return typeof status === "string" && Object.hasOwn(SUBSCRIPTION_STATUSES, status)
    ? SUBSCRIPTION_STATUSES[status]
    : undefined;
}

/**
 * A subscription's state from a status event. A trial marks the account
 * trialUsed for good (trial-once). The monthly allowance lasts only while
 * the subscription is in good standing: a status the kit reads as canceled
 * (canceled, unpaid, paused, incomplete_expired) clears it, packs survive.
 * past_due keeps it through the provider's payment retries.
 */
export function subscriptionDelta(
  uid: string,
  occurredAt: number,
  state: {
    status: EntitlementStatus;
    plan: string | null;
    currentPeriodEnd: number | null;
    cancelAtPeriodEnd: boolean;
    customerId: string | null;
  },
): EntitlementDelta {
  const { customerId, ...patch } = state;
  return {
    uid,
    occurredAt,
    patch: {
      ...patch,
      ...(customerId !== null ? { customerId } : {}),
      ...(state.status === "trialing" ? { trialUsed: true } : {}),
    },
    ...(state.status === "canceled" ? { credits: { setAllowance: null } } : {}),
  };
}

/** A subscription that is over: its monthly allowance goes with it, purchased packs survive. */
export function subscriptionEndedDelta(uid: string, occurredAt: number): EntitlementDelta {
  return {
    uid,
    occurredAt,
    patch: { status: "canceled", cancelAtPeriodEnd: false, currentPeriodEnd: null },
    credits: { setAllowance: null },
  };
}

/**
 * A paid one-time purchase: a credit pack (`credits` from the price's
 * metadata, written server-side at checkout, never from client input) is a
 * balance grant; any other one-time price is Lifetime, and no subscription
 * events will follow it.
 */
export function purchaseDelta(
  uid: string,
  occurredAt: number,
  purchase: { customerId: string | null; lookupKey: string | null; credits: number | null },
): EntitlementDelta {
  const link = purchase.customerId !== null ? { customerId: purchase.customerId } : {};
  if (purchase.credits !== null) return { uid, occurredAt, patch: link, credits: { grant: purchase.credits } };
  return {
    uid,
    occurredAt,
    patch: { status: "lifetime", plan: purchase.lookupKey, currentPeriodEnd: null, cancelAtPeriodEnd: false, ...link },
  };
}

/**
 * A full refund of a one-time purchase takes it back: a pack's credits
 * (clamped at 0), or Lifetime. A partial refund takes nothing back on any
 * provider: it is a goodwill credit on something the buyer keeps.
 */
export function refundDelta(uid: string, occurredAt: number, credits: number | null): EntitlementDelta {
  return credits !== null
    ? { uid, occurredAt, patch: {}, credits: { grant: -credits } }
    : { uid, occurredAt, patch: { status: "refunded", plan: null } };
}

/**
 * A subscription payment that opens a billing period (the first one, a
 * trial's zero-amount one too, and every renewal). A metered plan's
 * allowance resets (unused allowance does not roll over, packs do); the
 * customer link is recorded when the event carries one. Status comes from
 * the subscription's own events.
 */
export function periodDeltas(
  uid: string,
  occurredAt: number,
  customerId: string | null,
  monthlyCredits: number | null,
): EntitlementDelta[] {
  const patch = customerId !== null ? { customerId } : {};
  if (monthlyCredits !== null) return [{ uid, occurredAt, patch, credits: { setAllowance: monthlyCredits } }];
  return customerId !== null ? [{ uid, occurredAt, patch }] : [];
}

/**
 * Apply one delta; `paid` is always derived from the resulting status.
 *
 * The stale-event guard applies to STATUS-BEARING patches only. A patch
 * whose only field is `customerId` (subscription-mode
 * checkout.session.completed, credit-pack purchases) merges without
 * advancing `updatedAt`: Stripe stamps customer.subscription.created ~1s
 * BEFORE the session-completed event and delivers them in either order, so
 * letting the link-only patch advance the clock made the racing status
 * patch look stale — dropping paid/trialUsed and re-opening the free trial.
 *
 * Credit ops are relative (a grant skipped as "stale" would lose
 * purchased credits), so they always apply — replay safety is the event-id
 * dedupe's job.
 */
export function applyDelta(current: EntitlementDoc, delta: EntitlementDelta): EntitlementDoc {
  const { customerId, ...statusPatch } = delta.patch;
  let next = current;
  if (Object.keys(statusPatch).length > 0) {
    // Status-bearing patch: stale-guarded, advances the staleness clock.
    if (delta.occurredAt >= current.updatedAt) {
      next = { ...current, ...delta.patch, updatedAt: delta.occurredAt };
    }
  } else if (customerId !== undefined && customerId !== current.customerId) {
    // Link-only patch: clock-neutral merge (see docstring).
    next = { ...current, customerId };
  }
  if (delta.credits !== undefined) next = applyCredits(next, delta.credits);
  if (next === current) return current;
  next.paid = isPaidStatus(next.status);
  return next;
}

export type ProcessOutcome = { outcome: "applied"; uids: string[] } | { outcome: "duplicate" } | { outcome: "ignored" };

/** Apply a verified webhook result: commit its writes with its dedupe marker, then mirror claims. */
export async function processWebhookResult(
  result: WebhookResult,
  store: EntitlementStore,
  claims: ClaimsWriter,
): Promise<ProcessOutcome> {
  const uids = [...new Set(result.deltas.map((delta) => delta.uid))];
  // One write per account, its deltas applied in event order.
  const writes: EventWrite[] = uids.map((uid) => ({
    uid,
    mutate(current) {
      const base = current ?? DEFAULT_ENTITLEMENTS;
      let next = base;
      for (const delta of result.deltas) if (delta.uid === uid) next = applyDelta(next, delta);
      return next === base ? null : next;
    },
  }));

  const written = await store.applyEvent(result.eventId, writes);
  if (written === null) {
    // Already recorded. Mirror `paid` from the stored docs: this completes a
    // claims write that failed after the event committed, when the provider
    // retries the failed delivery.
    for (const uid of uids) {
      const doc = await store.get(uid);
      if (doc !== null) await claims.setPaid(uid, doc.paid);
    }
    return { outcome: "duplicate" };
  }
  for (const { uid, doc } of written) await claims.setPaid(uid, doc.paid);
  return written.length > 0 ? { outcome: "applied", uids: written.map(({ uid }) => uid) } : { outcome: "ignored" };
}
