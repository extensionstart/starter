import { describe, expect, it } from "vitest";
import { applyDelta, isPaidStatus, processWebhookResult, subscriptionStatus } from "../src/billing/entitlements.js";
import { hydrateDoc, type EntitlementDoc, type EntitlementStatus, type WebhookResult } from "../src/billing/types.js";
import { memoryPorts } from "./fakes.js";

const T1 = 1_700_000_000_000;
const T2 = T1 + 60_000;

const doc = (overrides: Partial<EntitlementDoc> = {}) => hydrateDoc(overrides);

it("isPaidStatus: trialing, active, past_due (grace) and lifetime are paid; nothing else is", () => {
  const table: Array<[EntitlementStatus | null, boolean]> = [
    ["trialing", true],
    ["active", true],
    ["past_due", true],
    ["lifetime", true],
    ["canceled", false],
    ["refunded", false],
    [null, false],
  ];
  for (const [status, paid] of table) expect(isPaidStatus(status), String(status)).toBe(paid);
});

it("subscriptionStatus reads only the provider statuses it knows", () => {
  expect(subscriptionStatus("unpaid")).toBe("canceled");
  for (const status of ["incomplete", "constructor", "toString", undefined, 1]) {
    expect(subscriptionStatus(status), String(status)).toBeUndefined();
  }
});

describe("applyDelta", () => {
  it("derives paid from the resulting status, never from the patch", () => {
    const canceled = applyDelta(doc({ status: "active", paid: true, updatedAt: T1 }), {
      uid: "u1",
      occurredAt: T2,
      patch: { status: "canceled" },
    });
    expect(canceled.paid).toBe(false);
  });

  it("checkout/subscription race: a link-only patch never shadows the status patch", () => {
    // Stripe stamps customer.subscription.created about a second before
    // checkout.session.completed and delivers them in either order. When
    // completed lands first, its customerId-only patch must not move the
    // clock, or the status patch (paid, trialUsed) is dropped and the same
    // customer can claim a second free trial.
    const afterCompleted = applyDelta(doc(), {
      uid: "u1",
      occurredAt: T2, // completed is stamped later
      patch: { customerId: "cus_1" },
    });
    expect(afterCompleted.customerId).toBe("cus_1");
    expect(afterCompleted.updatedAt).toBe(0); // clock-neutral

    const afterSubscription = applyDelta(afterCompleted, {
      uid: "u1",
      occurredAt: T1, // subscription.created is stamped earlier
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
      occurredAt: T1 + 1, // between T1 and T2: must still apply
      patch: { status: "past_due" },
    });
    expect(afterStatus.status).toBe("past_due");
  });

  it("credit ops are not stale-guarded (a late grant must never be lost)", () => {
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
