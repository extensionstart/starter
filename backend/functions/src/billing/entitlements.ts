/**
 * How webhook events change entitlements: the deltas every provider's
 * mapping builds, the pure transition that applies one, and the processing
 * of a verified event over the store and claims ports. This is the only
 * writer of customers/{uid}.
 *
 * - Idempotent: an event's dedupe marker commits with its writes
 *   (EntitlementStore.applyEvent), so a replay writes nothing, and it
 *   re-mirrors the claims in case a failure cut them short.
 * - Stale-event guard: providers deliver out of order under retry, so a
 *   status change older than the doc's updatedAt is ignored. A customerId
 *   link or a credit op never moves updatedAt, so it cannot hide the
 *   subscription event it races with.
 * - `paid` is copied into the auth claims after every write, so a gated
 *   check reads the ID token without a database round trip.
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
  "past_due", // a grace period: access stays while the provider retries the payment
  "lifetime",
]);

export function isPaidStatus(status: EntitlementStatus | null): boolean {
  return status !== null && PAID_STATUSES.has(status);
}

/**
 * A provider's subscription status as the kit's: every provider uses these
 * names, or some of them. Anything else (`incomplete`: checkout not
 * finished) is undefined and changes nothing.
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
 * A subscription's state from a status event. A trial sets trialUsed for
 * good (trial-once). The monthly allowance lasts only while the
 * subscription is in good standing: a status the kit reads as canceled
 * (canceled, unpaid, paused, incomplete_expired) clears it and keeps the
 * packs, while past_due keeps it through the provider's payment retries.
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

/** A subscription that is over: its monthly allowance goes with it, purchased packs stay. */
export function subscriptionEndedDelta(uid: string, occurredAt: number): EntitlementDelta {
  return {
    uid,
    occurredAt,
    patch: { status: "canceled", cancelAtPeriodEnd: false, currentPeriodEnd: null },
    credits: { setAllowance: null },
  };
}

/**
 * A paid one-time purchase. A credit pack (`credits`, copied from the
 * price's metadata by the server at checkout, never from client input)
 * grants its credits; any other one-time price is Lifetime.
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
 * (the balance stops at 0), or Lifetime. Every adapter skips a partial
 * refund: it is a goodwill credit on something the buyer keeps.
 */
export function refundDelta(uid: string, occurredAt: number, credits: number | null): EntitlementDelta {
  return credits !== null
    ? { uid, occurredAt, patch: {}, credits: { grant: -credits } }
    : { uid, occurredAt, patch: { status: "refunded", plan: null } };
}

/**
 * A subscription payment that opens a billing period: the first one (a
 * trial's zero-amount one too) and every renewal. A metered plan's
 * allowance resets, and the customer link is recorded when the event
 * carries one. Status comes from the subscription's own events.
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
 * Applies one delta. `paid` always follows from the resulting status.
 *
 * Only a patch with fields besides `customerId` is stale-guarded. A
 * customerId-only patch (Stripe's subscription-mode
 * checkout.session.completed, a credit pack) merges without moving
 * `updatedAt`. Stripe stamps customer.subscription.created about a second
 * before the session event and delivers them in either order; if the link
 * moved the clock, the status patch would look stale and the account would
 * lose paid and trialUsed, which reopens the free trial.
 *
 * Credit ops always apply, since a skipped grant would lose purchased
 * credits. Event-id dedupe keeps a replay from applying them twice.
 */
export function applyDelta(current: EntitlementDoc, delta: EntitlementDelta): EntitlementDoc {
  const { customerId, ...statusPatch } = delta.patch;
  let next = current;
  if (Object.keys(statusPatch).length > 0) {
    if (delta.occurredAt >= current.updatedAt) {
      next = { ...current, ...delta.patch, updatedAt: delta.occurredAt };
    }
  } else if (customerId !== undefined && customerId !== current.customerId) {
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
  // One write per account, with its deltas applied in event order.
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
    // Already recorded. Mirroring `paid` from the stored docs completes a
    // claims write that failed after the event committed, on the provider's retry.
    for (const uid of uids) {
      const doc = await store.get(uid);
      if (doc !== null) await claims.setPaid(uid, doc.paid);
    }
    return { outcome: "duplicate" };
  }
  for (const { uid, doc } of written) await claims.setPaid(uid, doc.paid);
  return written.length > 0 ? { outcome: "applied", uids: written.map(({ uid }) => uid) } : { outcome: "ignored" };
}
