import { describe, expect, it } from "vitest";
import {
  applyDelta,
  isPaidStatus,
  processWebhookResult,
  subscriptionDelta,
  subscriptionStatus,
} from "../src/billing/entitlements.js";
import { hydrateDoc, type EntitlementDoc, type EntitlementStatus, type WebhookResult } from "../src/billing/types.js";
import { memoryPorts } from "./fakes.js";

const T1 = 1_700_000_000_000;
const T2 = T1 + 60_000;

const doc = (overrides: Partial<EntitlementDoc> = {}) => hydrateDoc(overrides);

describe("isPaidStatus", () => {
  const table: Array<[EntitlementStatus | null, boolean]> = [
    ["trialing", true],
    ["active", true],
    ["past_due", true], // grace period retains access
    ["lifetime", true],
    ["canceled", false],
    ["refunded", false],
    [null, false],
  ];
  it.each(table)("%s → paid=%s", (status, expected) => {
    expect(isPaidStatus(status)).toBe(expected);
  });
});

describe("subscriptionStatus", () => {
  it("reads only the provider statuses it knows", () => {
    expect(subscriptionStatus("unpaid")).toBe("canceled");
    for (const status of ["incomplete", "constructor", "toString", undefined, 1]) {
      expect(subscriptionStatus(status), String(status)).toBeUndefined();
    }
  });
});

describe("subscriptionDelta", () => {
  const state = { plan: "premium_monthly", currentPeriodEnd: null, cancelAtPeriodEnd: false, customerId: null };

  it("clears the monthly allowance once the subscription is out of good standing", () => {
    for (const status of ["canceled", "unpaid", "paused", "incomplete_expired"]) {
      const delta = subscriptionDelta("u1", T1, { ...state, status: subscriptionStatus(status)! });
      expect(delta.credits, status).toEqual({ setAllowance: null });
    }
  });

  it("keeps the allowance while the subscription is in good standing, past_due included", () => {
    for (const status of ["trialing", "active", "past_due"]) {
      const delta = subscriptionDelta("u1", T1, { ...state, status: subscriptionStatus(status)! });
      expect(delta.credits, status).toBeUndefined();
    }
  });
});

describe("applyDelta", () => {
  it("applies the patch and stamps updatedAt from the event", () => {
    const next = applyDelta(doc(), {
      uid: "u1",
      occurredAt: T1,
      patch: { status: "active", plan: "premium_monthly", customerId: "cus_1" },
    });
    expect(next).toMatchObject({
      paid: true,
      status: "active",
      plan: "premium_monthly",
      customerId: "cus_1",
      updatedAt: T1,
    });
  });

  it("derives paid from the resulting status, never from the patch", () => {
    const canceled = applyDelta(doc({ status: "active", paid: true, updatedAt: T1 }), {
      uid: "u1",
      occurredAt: T2,
      patch: { status: "canceled" },
    });
    expect(canceled.paid).toBe(false);
  });

  it("ignores stale events (out-of-order webhook delivery)", () => {
    const current = doc({ status: "canceled", updatedAt: T2 });
    const next = applyDelta(current, {
      uid: "u1",
      occurredAt: T1, // older than the doc
      patch: { status: "active" },
    });
    expect(next).toBe(current);
  });

  it("keeps unrelated fields (customerId survives a status-only patch)", () => {
    const next = applyDelta(doc({ customerId: "cus_1", updatedAt: T1 }), {
      uid: "u1",
      occurredAt: T2,
      patch: { status: "trialing" },
    });
    expect(next.customerId).toBe("cus_1");
    expect(next.paid).toBe(true);
  });

  it("checkout/subscription race: a link-only patch never shadows the status patch", () => {
    // Stripe stamps customer.subscription.created ~1s BEFORE
    // checkout.session.completed and delivers them in either order. When
    // completed lands first, its customerId-only patch must not advance the
    // staleness clock — or the status patch (paid + trialUsed) is dropped
    // and the same customer can claim a second free trial.
    const afterCompleted = applyDelta(doc(), {
      uid: "u1",
      occurredAt: T2, // completed is stamped LATER
      patch: { customerId: "cus_1" },
    });
    expect(afterCompleted.customerId).toBe("cus_1");
    expect(afterCompleted.updatedAt).toBe(0); // clock-neutral

    const afterSubscription = applyDelta(afterCompleted, {
      uid: "u1",
      occurredAt: T1, // subscription.created is stamped EARLIER
      patch: {
        status: "trialing",
        plan: "premium_monthly",
        customerId: "cus_1",
        trialUsed: true,
      },
    });
    expect(afterSubscription).toMatchObject({
      paid: true,
      status: "trialing",
      trialUsed: true,
      customerId: "cus_1",
      updatedAt: T1,
    });
  });

  it("link-only patch with an unchanged customerId is a no-op", () => {
    const current = doc({ customerId: "cus_1", updatedAt: T1 });
    const next = applyDelta(current, { uid: "u1", occurredAt: T2, patch: { customerId: "cus_1" } });
    expect(next).toBe(current);
  });

  it("credit-only deltas are clock-neutral too (empty patch never advances updatedAt)", () => {
    // invoice.paid for a metered plan carries patch:{} + a credits op; if it
    // advanced the clock it could shadow the subscription.updated it races
    // with at every cycle renewal.
    const afterCredits = applyDelta(doc({ status: "active", paid: true, updatedAt: T1 }), {
      uid: "u1",
      occurredAt: T2,
      patch: {},
      credits: { setAllowance: 1000 },
    });
    expect(afterCredits.creditsAllowance).toBe(1000);
    expect(afterCredits.updatedAt).toBe(T1);

    const afterStatus = applyDelta(afterCredits, {
      uid: "u1",
      occurredAt: T1 + 1, // between T1 and T2 — must still apply
      patch: { status: "past_due" },
    });
    expect(afterStatus.status).toBe("past_due");
  });

  it("status-bearing patches are still stale-guarded, customerId included", () => {
    // A stale subscription event must stay dropped whole — its customerId
    // rides along only when the patch itself applies.
    const current = doc({ status: "canceled", customerId: "cus_2", updatedAt: T2 });
    const next = applyDelta(current, {
      uid: "u1",
      occurredAt: T1,
      patch: { status: "active", customerId: "cus_1" },
    });
    expect(next).toBe(current);
  });

  it("applies a credit grant together with a link-only patch, clock-neutral", () => {
    const next = applyDelta(doc(), {
      uid: "u1",
      occurredAt: T1,
      patch: { customerId: "cus_1" },
      credits: { grant: 500 },
    });
    expect(next).toMatchObject({ customerId: "cus_1", creditsRemaining: 500, updatedAt: 0 });
  });

  it("credit ops are NOT stale-guarded (a late grant must never be lost)", () => {
    const current = doc({ status: "active", paid: true, updatedAt: T2, creditsRemaining: 100, creditsAllowance: 1000 });
    const next = applyDelta(current, {
      uid: "u1",
      occurredAt: T1, // older than updatedAt
      patch: { status: "canceled" },
      credits: { grant: 500 },
    });
    // The stale patch is skipped, the grant lands, updatedAt is untouched.
    expect(next).toMatchObject({ status: "active", paid: true, creditsRemaining: 600, updatedAt: T2 });
  });
});

function result(deltas: WebhookResult["deltas"], eventId = "evt_1"): WebhookResult {
  return { eventId, deltas };
}

const grant = result([{ uid: "u1", occurredAt: T1, patch: {}, credits: { grant: 500 } }], "evt_grant");

describe("processWebhookResult", () => {
  it("applies deltas, mirrors claims, marks the event processed", async () => {
    const ports = memoryPorts();
    const outcome = await processWebhookResult(
      result([{ uid: "u1", occurredAt: T1, patch: { status: "active" } }]),
      ports.store,
      ports.claims,
    );
    expect(outcome).toEqual({ outcome: "applied", uids: ["u1"] });
    expect(ports.docs.get("u1")?.paid).toBe(true);
    expect(ports.claimWrites).toEqual([["u1", true]]);
    expect(ports.processed.has("evt_1")).toBe(true);
  });

  it("dedupes by event id — a replay writes nothing and only re-mirrors the claim", async () => {
    const ports = memoryPorts();
    const first = result([{ uid: "u1", occurredAt: T1, patch: { status: "active" } }]);
    await processWebhookResult(first, ports.store, ports.claims);
    const outcome = await processWebhookResult(first, ports.store, ports.claims);
    expect(outcome).toEqual({ outcome: "duplicate" });
    expect(ports.docWrites()).toBe(1);
    expect(ports.claimWrites).toEqual([
      ["u1", true],
      ["u1", true],
    ]);
  });

  it("marks unhandled events processed without writes", async () => {
    const ports = memoryPorts();
    const outcome = await processWebhookResult(result([]), ports.store, ports.claims);
    expect(outcome).toEqual({ outcome: "ignored" });
    expect(ports.docs.size).toBe(0);
    expect(ports.processed.has("evt_1")).toBe(true);
    await expect(processWebhookResult(result([]), ports.store, ports.claims)).resolves.toEqual({
      outcome: "duplicate",
    });
  });

  it("a stale delta against an existing doc is ignored, not written", async () => {
    const ports = memoryPorts();
    await processWebhookResult(
      result([{ uid: "u1", occurredAt: T2, patch: { status: "canceled" } }], "evt_new"),
      ports.store,
      ports.claims,
    );
    const outcome = await processWebhookResult(
      result([{ uid: "u1", occurredAt: T1, patch: { status: "active" } }], "evt_old"),
      ports.store,
      ports.claims,
    );
    expect(outcome).toEqual({ outcome: "ignored" });
    expect(ports.docs.get("u1")?.status).toBe("canceled");
  });

  it("a failure after a grant committed cannot grant twice; the retry mirrors the claim", async () => {
    const ports = memoryPorts();
    ports.failNextClaim(); // the grant commits, then the claims write fails: a 500
    await expect(processWebhookResult(grant, ports.store, ports.claims)).rejects.toThrow("auth API unavailable");
    // The provider retries the delivery.
    await expect(processWebhookResult(grant, ports.store, ports.claims)).resolves.toEqual({ outcome: "duplicate" });
    expect(ports.docs.get("u1")?.creditsRemaining).toBe(500);
    expect(ports.claimWrites).toEqual([["u1", false]]);
  });

  it("folds an event's deltas for one account in order, in one write", async () => {
    const ports = memoryPorts();
    await processWebhookResult(
      result([
        { uid: "u1", occurredAt: T1, patch: {}, credits: { grant: 500 } },
        { uid: "u1", occurredAt: T1, patch: {}, credits: { grant: 200 } },
      ]),
      ports.store,
      ports.claims,
    );
    expect(ports.docWrites()).toBe(1);
    expect(ports.docs.get("u1")).toMatchObject({ creditsRemaining: 700, packCreditsRemaining: 700 });
  });
});
