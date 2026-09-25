/** The credit ledger's pure transitions (applyCredits, consumeFromDoc) and the consume request. */
import { describe, expect, it } from "vitest";
import { applyCredits, consumeFromDoc, consumeLedgerId, parseConsumeBody } from "../src/billing/credits.js";
import { hydrateDoc, type EntitlementDoc } from "../src/billing/types.js";

const doc = (overrides: Partial<EntitlementDoc> = {}) => hydrateDoc(overrides);

/** A metered subscriber: 300 allowance credits left + 200 pack credits. */
const METERED = doc({
  status: "active",
  paid: true,
  creditsRemaining: 500,
  creditsAllowance: 1000,
  packCreditsRemaining: 200,
});

describe("applyCredits", () => {
  it("pack grant adds to both counters (null balance starts at 0)", () => {
    const next = applyCredits(doc(), { grant: 500 });
    expect(next).toMatchObject({ creditsRemaining: 500, packCreditsRemaining: 500, creditsAllowance: null });
    const topped = applyCredits(METERED, { grant: 500 });
    expect(topped).toMatchObject({ creditsRemaining: 1000, packCreditsRemaining: 700 });
  });

  it("allowance reset replaces ONLY the allowance portion — packs roll over, unused allowance does not", () => {
    const next = applyCredits(METERED, { setAllowance: 1000 });
    expect(next).toMatchObject({ creditsRemaining: 1200, creditsAllowance: 1000, packCreditsRemaining: 200 });
  });

  it("setAllowance null clears the allowance, packs survive", () => {
    const next = applyCredits(METERED, { setAllowance: null });
    expect(next).toMatchObject({ creditsRemaining: 200, creditsAllowance: null, packCreditsRemaining: 200 });
  });

  it("setAllowance null on a credits-free doc is a no-op (same object)", () => {
    const free = doc();
    expect(applyCredits(free, { setAllowance: null })).toBe(free);
    expect(applyCredits(free, {})).toBe(free);
  });

  it("negative grant (refund clawback) clamps at 0", () => {
    const next = applyCredits(doc({ creditsRemaining: 100, packCreditsRemaining: 80 }), { grant: -500 });
    expect(next).toMatchObject({ creditsRemaining: 0, packCreditsRemaining: 0 });
  });
});

describe("consumeFromDoc", () => {
  it("an account that never held credits has a balance of 0, not a free run", () => {
    expect(consumeFromDoc(doc(), 1)).toEqual({ ok: false, balance: 0 });
    // Any plan, paid included: a credit feature is metered everywhere.
    expect(consumeFromDoc(doc({ status: "active", paid: true }), 1)).toEqual({ ok: false, balance: 0 });
  });

  it("insufficient balance → the balance, nothing spent", () => {
    expect(consumeFromDoc(doc({ creditsRemaining: 2 }), 3)).toEqual({ ok: false, balance: 2 });
  });

  it("spends the allowance portion first", () => {
    const outcome = consumeFromDoc(METERED, 100);
    expect(outcome.ok).toBe(true);
    if (outcome.ok) {
      // 300 allowance-portion credits absorb the whole consume.
      expect(outcome.doc).toMatchObject({ creditsRemaining: 400, packCreditsRemaining: 200 });
    }
  });

  it("overflows into pack credits once the allowance portion is gone", () => {
    const outcome = consumeFromDoc(METERED, 400);
    expect(outcome.ok).toBe(true);
    if (outcome.ok) {
      expect(outcome.doc).toMatchObject({ creditsRemaining: 100, packCreditsRemaining: 100 });
    }
  });

  it("can spend down to exactly 0", () => {
    const outcome = consumeFromDoc(doc({ creditsRemaining: 5, packCreditsRemaining: 5 }), 5);
    expect(outcome.ok).toBe(true);
    if (outcome.ok) expect(outcome.doc.creditsRemaining).toBe(0);
  });
});

describe("parseConsumeBody / consumeLedgerId", () => {
  const key = "0f8b2c1e-4d5a-4b6c-8d7e-9f0a1b2c3d4e";

  it("valid body (amount defaults to 1)", () => {
    expect(parseConsumeBody({ feature: "summarize", idempotencyKey: key })).toEqual({
      feature: "summarize",
      amount: 1,
      idempotencyKey: key,
    });
  });

  it.each([
    [null],
    [{ feature: "", idempotencyKey: key }],
    [{ feature: "x".repeat(65), idempotencyKey: key }],
    [{ feature: "ok", idempotencyKey: "short" }],
    [{ feature: "ok", idempotencyKey: key, amount: 0 }],
    [{ feature: "ok", idempotencyKey: key, amount: 1.5 }],
    [{ feature: "ok", idempotencyKey: key, amount: 1001 }],
    [{ feature: "ok", idempotencyKey: "has spaces!!" }],
  ])("rejects %j", (body) => {
    expect(parseConsumeBody(body)).toBeNull();
  });

  it("ledger id is deterministic per idempotency key", () => {
    expect(consumeLedgerId("abc12345")).toBe("consume_abc12345");
  });
});
