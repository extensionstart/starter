import { describe, expect, it } from "vitest";
import { applyDelta, isPaidStatus, processWebhookResult, subscriptionStatus } from "../src/billing/entitlements.js";
import {
  hydrateDoc,
  type EntitlementDelta,
  type EntitlementDoc,
  type EntitlementStatus,
  type WebhookResult,
} from "../src/billing/types.js";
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
  for (const status of ["unpaid", "paused", "trial_ended"]) expect(subscriptionStatus(status), status).toBe("canceled");
  for (const status of ["incomplete", "incomplete_expired", "constructor", "toString", undefined, 1]) {
    expect(subscriptionStatus(status), String(status)).toBeUndefined();
  }
});

describe("applyDelta", () => {
  const subscription = (status: EntitlementStatus, occurredAt: number, customerId?: string): EntitlementDelta => ({
    uid: "u1",
    occurredAt,
    purchase: { id: "sub_1", status, plan: "premium_monthly", currentPeriodEnd: null, cancelAtPeriodEnd: false },
    ...(customerId !== undefined ? { customerId } : {}),
    ...(status === "trialing" ? { trialUsed: true } : {}),
  });
  const run = (...deltas: EntitlementDelta[]) => deltas.reduce(applyDelta, doc());

  it("derives paid from the resulting status", () => {
    expect(run(subscription("active", T1)).paid).toBe(true);
    expect(run(subscription("active", T1), subscription("canceled", T2)).paid).toBe(false);
  });

  it("checkout/subscription race: a customer link has no clock, so it hides nothing", () => {
    // Stripe stamps customer.subscription.created about a second before
    // checkout.session.completed and delivers them in either order. When
    // completed lands first, the older subscription event must still count,
    // or the account has no paid plan and can claim a second free trial.
    const after = run({ uid: "u1", occurredAt: T2, customerId: "cus_1" }, subscription("trialing", T1, "cus_1"));
    expect(after).toMatchObject({
      paid: true,
      status: "trialing",
      trialUsed: true,
      customerId: "cus_1",
      updatedAt: T1,
    });
  });

  it("credits have no clock either: a late grant is never lost, and a period's reset hides nothing", () => {
    const after = run(
      subscription("active", T1),
      // invoice.paid races with the subscription's own update at every renewal.
      { uid: "u1", occurredAt: T2, credits: { setAllowance: 1000 } },
      subscription("past_due", T1 + 1),
      { uid: "u1", occurredAt: T1 - 1, credits: { grant: 500 } },
    );
    expect(after).toMatchObject({ status: "past_due", creditsAllowance: 1000, creditsRemaining: 1500 });
  });

  it("a late event changes nothing but trialUsed", () => {
    const current = run(subscription("active", T2), { uid: "u1", occurredAt: T2, credits: { setAllowance: 1000 } });
    // The end of an earlier unpaid spell, delivered after the customer paid.
    expect(applyDelta(current, subscription("canceled", T1))).toBe(current);
    expect(applyDelta(current, subscription("trialing", T1))).toEqual({ ...current, trialUsed: true });
  });

  it("a doc from before `purchases` still has its clock: a late event cannot bring back what ended", () => {
    const old = doc({ status: "canceled", updatedAt: T2 });
    expect(applyDelta(old, subscription("active", T1))).toBe(old);
    expect(applyDelta(old, subscription("active", T2 + 1)).paid).toBe(true);
  });
});

function result(deltas: WebhookResult["deltas"], eventId = "evt_1"): WebhookResult {
  return { eventId, deltas };
}

const grant = result([{ uid: "u1", occurredAt: T1, credits: { grant: 500 } }], "evt_grant");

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
        { uid: "u1", occurredAt: T1, credits: { grant: 500 } },
        { uid: "u1", occurredAt: T1, credits: { grant: 200 } },
      ]),
      ports.store,
      ports.claims,
    );
    expect(ports.docWrites()).toBe(1);
    expect(ports.docs.get("u1")).toMatchObject({ creditsRemaining: 700, packCreditsRemaining: 700 });
  });
});
