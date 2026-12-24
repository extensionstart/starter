/**
 * How webhook events change entitlements: the deltas every provider's
 * mapping builds, the pure transition that applies one, and the processing
 * of a verified event over the store and claims ports. This is the only
 * writer of customers/{uid}.
 *
 * - Idempotent: an event's dedupe marker commits with its writes
 *   (EntitlementStore.applyEvent), so a replay writes nothing, and it
 *   re-mirrors the claims in case a failure cut them short.
 * - In any order: providers deliver out of order under retry, so an event
 *   older than the last one about the same purchase is ignored. Each
 *   subscription and Lifetime payment keeps its own state, because an
 *   account can hold more than one and the end of one must not end another.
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
  type Purchase,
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
 * names, or some of them. Anything else is undefined and changes nothing:
 * `incomplete` is a checkout nobody has paid yet, `incomplete_expired` one
 * nobody ever paid.
 */
const SUBSCRIPTION_STATUSES: Record<string, EntitlementStatus> = {
  trialing: "trialing",
  active: "active",
  past_due: "past_due",
  canceled: "canceled",
  unpaid: "canceled",
  paused: "canceled",
  trial_ended: "canceled", // Polar: a trial without a card is over, and nobody has paid yet
};

export function subscriptionStatus(status: unknown): EntitlementStatus | undefined {
  return typeof status === "string" && Object.hasOwn(SUBSCRIPTION_STATUSES, status)
    ? SUBSCRIPTION_STATUSES[status]
    : undefined;
}

/** Nothing renews and nothing is about to end: Lifetime, and whatever is over. */
const NO_PERIOD = { currentPeriodEnd: null, cancelAtPeriodEnd: false };

/** A subscription's state from a status event. A trial sets trialUsed for good (trial-once). */
export function subscriptionDelta(
  uid: string,
  occurredAt: number,
  subscription: {
    id: string;
    status: EntitlementStatus;
    plan: string | null;
    currentPeriodEnd: number | null;
    cancelAtPeriodEnd: boolean;
    customerId: string | null;
  },
): EntitlementDelta {
  const { customerId, ...purchase } = subscription;
  return {
    uid,
    occurredAt,
    purchase: purchase.status === "canceled" ? { ...purchase, ...NO_PERIOD } : purchase,
    ...(customerId !== null ? { customerId } : {}),
    ...(purchase.status === "trialing" ? { trialUsed: true } : {}),
  };
}

/**
 * A paid one-time purchase. A credit pack (`credits`, from the seller's
 * catalog, never from anything the buyer can set) grants its credits; any
 * other one-time price is Lifetime. `id` names the payment, and its refund
 * carries the same one.
 */
export function purchaseDelta(
  uid: string,
  occurredAt: number,
  payment: { id: string; customerId: string | null; lookupKey: string | null; credits: number | null },
): EntitlementDelta {
  const link = payment.customerId !== null ? { customerId: payment.customerId } : {};
  if (payment.credits !== null) return { uid, occurredAt, ...link, credits: { grant: payment.credits } };
  return {
    uid,
    occurredAt,
    ...link,
    purchase: { id: payment.id, status: "lifetime", plan: payment.lookupKey, ...NO_PERIOD },
  };
}

/**
 * A full refund of a one-time purchase takes it back: a pack's credits
 * (the balance stops at 0), or Lifetime. Every adapter skips a partial
 * refund: it is a goodwill credit on something the buyer keeps.
 */
export function refundDelta(
  uid: string,
  occurredAt: number,
  payment: { id: string; credits: number | null },
): EntitlementDelta {
  return payment.credits !== null
    ? { uid, occurredAt, credits: { grant: -payment.credits } }
    : { uid, occurredAt, purchase: { id: payment.id, status: "refunded", plan: null, ...NO_PERIOD } };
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
  const link = customerId !== null ? { customerId } : {};
  if (monthlyCredits !== null) return [{ uid, occurredAt, ...link, credits: { setAllowance: monthlyCredits } }];
  return customerId !== null ? [{ uid, occurredAt, ...link }] : [];
}

/**
 * Whether an event is old news about a purchase. Stripe dates events to the
 * second, so an end can share its time with the change before it: the end
 * holds, in whichever order the two arrive.
 */
function isStale(
  known: Pick<EntitlementDoc, "status" | "updatedAt"> | undefined,
  status: EntitlementStatus,
  occurredAt: number,
): boolean {
  if (known === undefined) return false;
  if (occurredAt === known.updatedAt) return isPaidStatus(status) && !isPaidStatus(known.status);
  return occurredAt < known.updatedAt;
}

/**
 * The purchase the account shows: Lifetime, else a running subscription, else
 * what is over. Among equals, the one with the newest event.
 */
function bestPurchase(purchases: Purchase[]): Purchase | undefined {
  const rank = ({ status }: Purchase) => (status === "lifetime" ? 2 : isPaidStatus(status) ? 1 : 0);
  return purchases.sort((a, b) => rank(b) - rank(a) || b.updatedAt - a.updatedAt)[0];
}

/**
 * Applies one delta. `paid` always follows from the resulting status.
 *
 * An event about a subscription or a Lifetime payment changes that purchase
 * only, and the account then shows the best one it has. So Lifetime outlives
 * the subscription the buyer had before, and canceling a duplicate
 * subscription leaves the other. A metered plan's monthly allowance goes when
 * the last running subscription ends (past_due still runs, unpaid and paused
 * do not); purchased packs stay.
 *
 * An event that is not about one of them has no clock. A customer link
 * (Stripe's checkout.session.completed) cannot hide the subscription event it
 * races with, and paid credits apply however late they arrive, since a
 * skipped grant would lose what someone bought. Event-id dedupe keeps a
 * replay from applying them twice.
 */
export function applyDelta(current: EntitlementDoc, delta: EntitlementDelta): EntitlementDoc {
  const { occurredAt, purchase, customerId, trialUsed, credits } = delta;
  let next = current;
  // Even a stale event says that the account had its trial.
  if (trialUsed === true && !current.trialUsed) next = { ...next, trialUsed };
  if (purchase !== undefined) {
    const { id, ...state } = purchase;
    // A doc from before `purchases` has one clock, its own. Without it, a late
    // event could bring back what that doc says is over.
    const known = current.purchases[id] ?? (Object.keys(current.purchases).length === 0 ? current : undefined);
    if (isStale(known, state.status, occurredAt)) return next;
    const purchases = { ...current.purchases, [id]: { ...state, updatedAt: occurredAt } };
    const all = Object.values(purchases);
    next = { ...next, purchases, ...bestPurchase(all) };
    const running = all.some(({ status }) => status !== "lifetime" && isPaidStatus(status));
    if (state.status === "canceled" && !running) next = applyCredits(next, { setAllowance: null });
  }
  if (customerId !== undefined && customerId !== current.customerId) next = { ...next, customerId };
  if (credits !== undefined) next = applyCredits(next, credits);
  return next === current ? current : { ...next, paid: isPaidStatus(next.status) };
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
