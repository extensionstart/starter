/**
 * The contract every BillingAdapter must pass. Each provider runs it
 * through a binding that encodes the canonical events below in its own
 * webhook format. Every event goes through handleWebhook (verification and
 * mapping) and processWebhookResult (dedupe, stale guard, claims), and the
 * suite asserts the resulting entitlements, not the adapter's internals.
 */
import { describe, expect, it } from "vitest";
import { processWebhookResult } from "../src/billing/entitlements.js";
import {
  AlreadySubscribedError,
  PriceUnavailableError,
  WebhookVerificationError,
  type BillingAdapter,
  type EntitlementDoc,
} from "../src/billing/types.js";
import { memoryPorts } from "./fakes.js";

export type CanonicalEvent =
  | { kind: "checkoutSubscription"; uid: string; customerId: string; eventId: string; at: number }
  | {
      kind: "checkoutLifetime";
      uid: string;
      customerId: string;
      plan: string;
      /** The provider's id for the payment, "1" unless the test makes two. */
      paymentId?: string;
      eventId: string;
      at: number;
    }
  | {
      kind: "subscriptionStatus";
      uid: string;
      customerId: string;
      status: "trialing" | "active" | "past_due" | "paused";
      plan: string;
      cancelAtPeriodEnd?: boolean;
      periodEnd?: number;
      /** The provider's id for the subscription, "sub_1" unless the test makes two. */
      subscriptionId?: string;
      eventId: string;
      at: number;
    }
  | { kind: "subscriptionDeleted"; uid: string; subscriptionId?: string; eventId: string; at: number }
  /** The payment that opens a metered subscription's first period (a trial's zero-amount one too). */
  | { kind: "meteredFirstPeriod"; uid: string; customerId: string; monthlyCredits: number; eventId: string; at: number }
  /** A full refund of the payment. */
  | { kind: "refund"; uid: string; paymentId?: string; eventId: string; at: number }
  /** Part of the purchase refunded, the rest kept. */
  | { kind: "partialRefund"; uid: string; eventId: string; at: number }
  /**
   * A paid one-time purchase of something else in the same provider account,
   * by one of the kit's users, with whatever a customer can write into it.
   */
  | { kind: "foreignPurchase"; uid: string; eventId: string; at: number };

export interface AdapterContractBinding {
  /**
   * The provider's adapter. Its catalog sells `premium_monthly` (a
   * subscription) and `credits_500` (a one-time credit pack), nothing else.
   */
  adapter: BillingAdapter;
  /**
   * Encode a canonical event as this provider's signed webhook request
   * (headers carry the provider's signature scheme, lowercase names).
   * `event.at` is when the event happened, `deliveredAt` when this delivery
   * attempt is signed: later than `at` for a retry.
   */
  encode(event: CanonicalEvent, deliveredAt: number): { rawBody: string; headers: Record<string, string> };
}

interface Harness {
  docs: Map<string, EntitlementDoc>;
  claims: Array<[string, boolean]>;
  /** Entitlement doc writes, counted: a replay must add none. */
  writes: () => number;
  /** Deliver `event`, signed at `deliveredAt` (default: when it happened). */
  deliver(event: CanonicalEvent, deliveredAt?: number): Promise<string>;
}

function createHarness(binding: AdapterContractBinding): Harness {
  const ports = memoryPorts();
  return {
    docs: ports.docs,
    claims: ports.claimWrites,
    writes: ports.docWrites,
    async deliver(event, deliveredAt = event.at) {
      const { rawBody, headers } = binding.encode(event, deliveredAt);
      const result = await binding.adapter.handleWebhook(rawBody, (name) => headers[name.toLowerCase()]);
      return (await processWebhookResult(result, ports.store, ports.claims)).outcome;
    },
  };
}

const T = 1_700_000_000_000;
const MIN = 60_000;

export function runBillingAdapterContract(name: string, makeBinding: () => AdapterContractBinding): void {
  describe(`BillingAdapter contract: ${name}`, () => {
    it("subscription lifecycle: trial → active → cancel-pending → canceled", async () => {
      const h = createHarness(makeBinding());
      await h.deliver({ kind: "checkoutSubscription", uid: "u1", customerId: "c1", eventId: "e1", at: T });
      await h.deliver({
        kind: "subscriptionStatus",
        uid: "u1",
        customerId: "c1",
        status: "trialing",
        plan: "premium_monthly",
        eventId: "e2",
        at: T + MIN,
      });
      expect(h.docs.get("u1")).toMatchObject({ paid: true, status: "trialing", trialUsed: true, customerId: "c1" });

      await h.deliver({
        kind: "subscriptionStatus",
        uid: "u1",
        customerId: "c1",
        status: "active",
        plan: "premium_monthly",
        eventId: "e3",
        at: T + 2 * MIN,
      });
      expect(h.docs.get("u1")).toMatchObject({ paid: true, status: "active", trialUsed: true });

      await h.deliver({
        kind: "subscriptionStatus",
        uid: "u1",
        customerId: "c1",
        status: "active",
        plan: "premium_monthly",
        cancelAtPeriodEnd: true,
        eventId: "e4",
        at: T + 3 * MIN,
      });
      expect(h.docs.get("u1")).toMatchObject({ paid: true, cancelAtPeriodEnd: true });

      await h.deliver({ kind: "subscriptionDeleted", uid: "u1", eventId: "e5", at: T + 4 * MIN });
      expect(h.docs.get("u1")).toMatchObject({ paid: false, status: "canceled", trialUsed: true });
    });

    it("a metered plan's first period grants its allowance, not only renewals", async () => {
      const h = createHarness(makeBinding());
      await h.deliver({
        kind: "meteredFirstPeriod",
        uid: "u3",
        customerId: "c3",
        monthlyCredits: 1000,
        eventId: "e1",
        at: T,
      });
      expect(h.docs.get("u3")).toMatchObject({ creditsAllowance: 1000, creditsRemaining: 1000 });
    });

    it("past_due keeps access and the allowance (grace); out of good standing loses both", async () => {
      const h = createHarness(makeBinding());
      const status = (status: "past_due" | "paused", eventId: string, at: number): CanonicalEvent => ({
        kind: "subscriptionStatus",
        uid: "u3",
        customerId: "c3",
        status,
        plan: "premium_monthly",
        eventId,
        at,
      });
      await h.deliver({
        kind: "meteredFirstPeriod",
        uid: "u3",
        customerId: "c3",
        monthlyCredits: 1000,
        eventId: "e1",
        at: T,
      });
      await h.deliver(status("past_due", "e2", T + MIN));
      expect(h.docs.get("u3")).toMatchObject({
        paid: true,
        status: "past_due",
        creditsAllowance: 1000,
        creditsRemaining: 1000,
      });
      await h.deliver(status("paused", "e3", T + 2 * MIN));
      expect(h.docs.get("u3")).toMatchObject({ paid: false, creditsAllowance: null, creditsRemaining: 0 });
    });

    it("lifetime purchase → paid until refunded", async () => {
      const h = createHarness(makeBinding());
      await h.deliver({
        kind: "checkoutLifetime",
        uid: "u2",
        customerId: "c2",
        plan: "premium_lifetime",
        eventId: "e1",
        at: T,
      });
      // customerId recorded: Manage billing opens for a one-time buyer too.
      expect(h.docs.get("u2")).toMatchObject({
        paid: true,
        status: "lifetime",
        plan: "premium_lifetime",
        customerId: "c2",
      });

      await h.deliver({ kind: "refund", uid: "u2", eventId: "e2", at: T + MIN });
      expect(h.docs.get("u2")).toMatchObject({ paid: false, status: "refunded" });
    });

    /** An account with more than one purchase: short events about u4's subscriptions and Lifetime payments. */
    const subscription = (
      subscriptionId: string,
      status: "active" | "paused",
      eventId: string,
      at: number,
    ): CanonicalEvent => ({
      kind: "subscriptionStatus",
      uid: "u4",
      customerId: "c4",
      status,
      plan: "premium_monthly",
      subscriptionId,
      eventId,
      at,
    });
    const subscriptionEnd = (subscriptionId: string, eventId: string, at: number): CanonicalEvent => ({
      kind: "subscriptionDeleted",
      uid: "u4",
      subscriptionId,
      eventId,
      at,
    });
    const lifetime = (paymentId: string, eventId: string, at: number): CanonicalEvent => ({
      kind: "checkoutLifetime",
      uid: "u4",
      customerId: "c4",
      plan: "premium_lifetime",
      paymentId,
      eventId,
      at,
    });

    it("Lifetime next to a subscription: the end of either leaves the other", async () => {
      const h = createHarness(makeBinding());
      const shows = (status: string) => expect(h.docs.get("u4")).toMatchObject({ paid: true, status });
      await h.deliver(subscription("sub_1", "active", "e1", T));
      // Lifetime counts even when a newer event about the subscription overtakes it.
      await h.deliver(subscription("sub_1", "active", "e3", T + 2 * MIN));
      await h.deliver(lifetime("1", "e2", T + MIN));
      shows("lifetime");
      // The buyer returns it, and the subscription is still there.
      await h.deliver({ kind: "refund", uid: "u4", paymentId: "1", eventId: "e4", at: T + 3 * MIN });
      shows("active");
      // They buy it again, and this time the subscription ends.
      await h.deliver(lifetime("2", "e5", T + 4 * MIN));
      await h.deliver(subscriptionEnd("sub_1", "e6", T + 5 * MIN));
      shows("lifetime");
      expect(h.docs.get("u4")).toMatchObject({ plan: "premium_lifetime", currentPeriodEnd: null });

      await h.deliver({ kind: "refund", uid: "u4", paymentId: "2", eventId: "e7", at: T + 6 * MIN });
      expect(h.docs.get("u4")).toMatchObject({ paid: false, status: "refunded" });
    });

    it("two subscriptions, or two Lifetime payments: the end of one leaves the other", async () => {
      const h = createHarness(makeBinding());
      // The first one stops being paid, so the customer subscribes again.
      await h.deliver(subscription("sub_1", "active", "e1", T));
      await h.deliver(subscription("sub_1", "paused", "e2", T + MIN));
      expect(h.docs.get("u4")).toMatchObject({ paid: false });
      await h.deliver(subscription("sub_2", "active", "e3", T + 2 * MIN));
      await h.deliver({
        kind: "meteredFirstPeriod",
        uid: "u4",
        customerId: "c4",
        monthlyCredits: 1000,
        eventId: "e4",
        at: T + 2 * MIN,
      });
      await h.deliver(subscription("sub_1", "paused", "e5", T + 3 * MIN));
      await h.deliver(subscriptionEnd("sub_1", "e6", T + 4 * MIN));
      expect(h.docs.get("u4")).toMatchObject({ paid: true, status: "active", creditsRemaining: 1000 });
      await h.deliver(subscriptionEnd("sub_2", "e7", T + 5 * MIN));
      expect(h.docs.get("u4")).toMatchObject({ paid: false, status: "canceled", creditsRemaining: 0 });

      // Paid twice by mistake, and one payment refunded.
      await h.deliver(lifetime("1", "e8", T + 6 * MIN));
      await h.deliver(lifetime("2", "e9", T + 7 * MIN));
      await h.deliver({ kind: "refund", uid: "u4", paymentId: "2", eventId: "e10", at: T + 8 * MIN });
      expect(h.docs.get("u4")).toMatchObject({ paid: true, status: "lifetime" });
    });

    it("only a full refund revokes: a partial one leaves the purchase", async () => {
      const h = createHarness(makeBinding());
      await h.deliver({
        kind: "checkoutLifetime",
        uid: "u2",
        customerId: "c2",
        plan: "premium_lifetime",
        eventId: "e1",
        at: T,
      });
      expect(await h.deliver({ kind: "partialRefund", uid: "u2", eventId: "e2", at: T + MIN })).toBe("ignored");
      expect(h.docs.get("u2")).toMatchObject({ paid: true, status: "lifetime" });
    });

    it("a paused subscription loses access like a canceled one", async () => {
      const h = createHarness(makeBinding());
      await h.deliver({
        kind: "subscriptionStatus",
        uid: "u1",
        customerId: "c1",
        status: "active",
        plan: "premium_monthly",
        eventId: "e1",
        at: T,
      });
      await h.deliver({
        kind: "subscriptionStatus",
        uid: "u1",
        customerId: "c1",
        status: "paused",
        plan: "premium_monthly",
        eventId: "e2",
        at: T + MIN,
      });
      expect(h.docs.get("u1")).toMatchObject({ paid: false, status: "canceled" });
    });

    it("replayed events are deduped: one entitlement write, the claim only re-mirrored", async () => {
      const h = createHarness(makeBinding());
      const event: CanonicalEvent = {
        kind: "subscriptionStatus",
        uid: "u1",
        customerId: "c1",
        status: "active",
        plan: "p",
        eventId: "e1",
        at: T,
      };
      expect(await h.deliver(event)).toBe("applied");
      expect(await h.deliver(event)).toBe("duplicate");
      expect(h.writes()).toBe(1);
      expect(h.claims).toEqual([
        ["u1", true],
        ["u1", true],
      ]);
    });

    it("out-of-order delivery cannot resurrect a canceled subscription", async () => {
      const h = createHarness(makeBinding());
      await h.deliver({ kind: "subscriptionDeleted", uid: "u1", eventId: "e2", at: T + MIN });
      const outcome = await h.deliver({
        kind: "subscriptionStatus",
        uid: "u1",
        customerId: "c1",
        status: "active",
        plan: "p",
        eventId: "e1",
        at: T,
      });
      expect(outcome).toBe("ignored");
      expect(h.docs.get("u1")).toMatchObject({ paid: false, status: "canceled" });
    });

    it("an end holds against another status from the same second, in either order", async () => {
      // Stripe dates events to the second, so the end of a subscription can
      // share its time with the update before it.
      for (const endFirst of [true, false]) {
        const h = createHarness(makeBinding());
        const events: CanonicalEvent[] = [
          { kind: "subscriptionDeleted", uid: "u1", eventId: "e2", at: T },
          {
            kind: "subscriptionStatus",
            uid: "u1",
            customerId: "c1",
            status: "past_due",
            plan: "p",
            eventId: "e1",
            at: T,
          },
        ];
        for (const event of endFirst ? events : events.reverse()) await h.deliver(event);
        expect(h.docs.get("u1"), endFirst ? "end first" : "end last").toMatchObject({
          paid: false,
          status: "canceled",
        });
      }
    });

    it("a retry is dated by when the event happened, not by its redelivery", async () => {
      // e1's first delivery failed; the provider retries it after e2 landed.
      // Its signature is fresh, its event is not.
      const h = createHarness(makeBinding());
      await h.deliver({ kind: "subscriptionDeleted", uid: "u1", eventId: "e2", at: T + MIN });
      const outcome = await h.deliver(
        { kind: "subscriptionStatus", uid: "u1", customerId: "c1", status: "active", plan: "p", eventId: "e1", at: T },
        T + 10 * MIN,
      );
      expect(outcome).toBe("ignored");
      expect(h.docs.get("u1")).toMatchObject({ paid: false, status: "canceled" });
    });

    it("checkout: a paid plan refuses a second subscription but still buys a pack", async () => {
      const { adapter } = makeBinding();
      await expect(
        adapter.createCheckout({ uid: "u1", lookupKey: "premium_monthly", hasPaidPlan: true }),
      ).rejects.toBeInstanceOf(AlreadySubscribedError);
      await expect(
        adapter.createCheckout({ uid: "u1", lookupKey: "credits_500", hasPaidPlan: true }),
      ).resolves.toHaveProperty("url");
    });

    it("checkout: a lookup key with nothing purchasable behind it is a PriceUnavailableError", async () => {
      const { adapter } = makeBinding();
      await expect(adapter.createCheckout({ uid: "u1", lookupKey: "nope" })).rejects.toBeInstanceOf(
        PriceUnavailableError,
      );
    });

    it("rejects a bad signature, and a missing one as the caller's fault", async () => {
      // A binding whose verifier is the kit's own code verifies real HMACs
      // here; the Stripe binding fakes verification (its gateway wraps the
      // SDK), and stripe-gateway.test.ts checks the real one against
      // SDK-signed events.
      const binding = makeBinding();
      await expect(binding.adapter.handleWebhook("{}", () => "definitely-invalid")).rejects.toThrow();
      // The route maps WebhookVerificationError to a 400 logged as a
      // warning; anything else is a 500 logged as an error. An unsigned POST
      // (the doctor's probe, a stray request) must be the former for every
      // adapter.
      await expect(binding.adapter.handleWebhook("{}", () => undefined)).rejects.toBeInstanceOf(
        WebhookVerificationError,
      );
    });

    it("a purchase the kit did not sell grants nothing", async () => {
      const h = createHarness(makeBinding());
      expect(await h.deliver({ kind: "foreignPurchase", uid: "u1", eventId: "e1", at: T })).toBe("ignored");
      expect(h.docs.size).toBe(0);
    });

    it("unknown events are acknowledged without entitlement writes", async () => {
      const h = createHarness(makeBinding());
      // Encoded as a refund with no uid → providers map it to zero deltas.
      const outcome = await h.deliver({ kind: "refund", uid: "", eventId: "e9", at: T });
      expect(outcome).toBe("ignored");
      expect(h.docs.size).toBe(0);
    });
  });
}
