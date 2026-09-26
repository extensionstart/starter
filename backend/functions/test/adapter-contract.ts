/**
 * The contract every BillingAdapter must pass. Each provider's adapter
 * runs this suite through a binding that encodes canonical lifecycle
 * events into its webhook format.
 *
 * The suite drives the full server pipeline — handleWebhook (signature
 * verify + mapping) → processWebhookResult (dedupe, stale-guard, claims) —
 * and asserts the resulting entitlement states, not adapter internals.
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
  | { kind: "checkoutLifetime"; uid: string; customerId: string; plan: string; eventId: string; at: number }
  | {
      kind: "subscriptionStatus";
      uid: string;
      customerId: string;
      status: "trialing" | "active" | "past_due" | "paused";
      plan: string;
      cancelAtPeriodEnd?: boolean;
      periodEnd?: number;
      eventId: string;
      at: number;
    }
  | { kind: "subscriptionDeleted"; uid: string; eventId: string; at: number }
  /** The payment that opens a metered subscription's first period (a trial's zero-amount one too). */
  | { kind: "meteredFirstPeriod"; uid: string; customerId: string; monthlyCredits: number; eventId: string; at: number }
  /** A full refund of the purchase. */
  | { kind: "refund"; uid: string; eventId: string; at: number }
  /** Part of the purchase refunded, the rest kept. */
  | { kind: "partialRefund"; uid: string; eventId: string; at: number };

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

    it("past_due retains access (grace)", async () => {
      const h = createHarness(makeBinding());
      await h.deliver({
        kind: "subscriptionStatus",
        uid: "u1",
        customerId: "c1",
        status: "past_due",
        plan: "premium_monthly",
        eventId: "e1",
        at: T,
      });
      expect(h.docs.get("u1")).toMatchObject({ paid: true, status: "past_due" });
    });

    it("the monthly allowance lasts only while the subscription is in good standing", async () => {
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
      expect(h.docs.get("u3")).toMatchObject({ creditsAllowance: 1000, creditsRemaining: 1000 });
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

    it("rejects a bad signature", async () => {
      // A binding whose verifier is the kit's own code verifies real HMACs
      // here; the Stripe binding fakes verification (its gateway wraps the
      // SDK), and stripe-gateway.test.ts checks the real one against
      // SDK-signed events.
      const binding = makeBinding();
      await expect(binding.adapter.handleWebhook("{}", () => "definitely-invalid")).rejects.toThrow();
    });

    it("rejects a missing signature header as the caller's fault", async () => {
      // The route maps WebhookVerificationError to a 400 logged as a
      // warning; anything else is a 500 logged as an error. An unsigned POST
      // (the doctor's probe, a stray request) must be the former for every
      // adapter.
      const binding = makeBinding();
      await expect(binding.adapter.handleWebhook("{}", () => undefined)).rejects.toBeInstanceOf(
        WebhookVerificationError,
      );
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
