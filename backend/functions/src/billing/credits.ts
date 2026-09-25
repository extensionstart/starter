/**
 * The Firestore-authoritative credit ledger — pure state
 * transitions; all I/O lives in each backend's consumeCredits port (behind
 * /credits/consume in routes.ts) and the webhook pipeline (entitlements.ts).
 *
 * Model ("one visible balance, two counters"):
 * - creditsRemaining          — total spendable (client-mirrored)
 * - creditsAllowance          — the metered plan's monthly grant (display cap)
 * - packCreditsRemaining      — backend-only rollover portion (purchased packs)
 *
 * Rules:
 * - consume spends the allowance portion first, then packs;
 * - the reset of each paid period replaces ONLY the allowance portion:
 *   unused allowance does not roll over, packs always do;
 * - pack grants/refunds adjust both counters (clamped at 0).
 *
 * Why Firestore and not Stripe Meters/Credit Grants: Stripe's credit
 * primitives are invoicing-oriented and eventually consistent — unusable for
 * a synchronous "can this feature run right now" check. The authoritative
 * balance lives in customers/{uid} (server-written only; rules deny client
 * writes), and the provider stays what it is: the payment rail.
 */
import type { CreditsOp, EntitlementDoc } from "./types.js";

/** Apply a webhook credit op (grant / allowance reset). Pure; returns the
 * SAME object when nothing changes (no-op detection for the write path). */
export function applyCredits(doc: EntitlementDoc, op: CreditsOp): EntitlementDoc {
  let creditsRemaining = doc.creditsRemaining;
  let creditsAllowance = doc.creditsAllowance;
  let packCreditsRemaining = doc.packCreditsRemaining;

  if (op.grant !== undefined && op.grant !== 0) {
    creditsRemaining = Math.max(0, (creditsRemaining ?? 0) + op.grant);
    packCreditsRemaining = Math.max(0, packCreditsRemaining + op.grant);
  }
  if (op.setAllowance !== undefined) {
    if (op.setAllowance === null) {
      // Subscription ended: the allowance portion evaporates, packs survive.
      creditsAllowance = null;
      creditsRemaining = creditsRemaining === null ? null : packCreditsRemaining;
    } else {
      creditsAllowance = op.setAllowance;
      creditsRemaining = packCreditsRemaining + op.setAllowance;
    }
  }

  if (
    creditsRemaining === doc.creditsRemaining &&
    creditsAllowance === doc.creditsAllowance &&
    packCreditsRemaining === doc.packCreditsRemaining
  ) {
    return doc;
  }
  return { ...doc, creditsRemaining, creditsAllowance, packCreditsRemaining };
}

export type ConsumeOutcome = { ok: true; doc: EntitlementDoc } | { ok: false; balance: number };

/**
 * Transactional-decrement core: allowance portion first, then packs. A
 * credit feature always needs a balance, on every plan: an account that
 * never held credits (creditsRemaining null) has 0, so it gets the
 * top-up answer like any exhausted balance, never a free run.
 */
export function consumeFromDoc(doc: EntitlementDoc, amount: number): ConsumeOutcome {
  const balance = doc.creditsRemaining ?? 0;
  if (balance < amount) return { ok: false, balance };
  const allowancePortion = balance - doc.packCreditsRemaining;
  const fromPacks = Math.max(0, amount - allowancePortion);
  return {
    ok: true,
    doc: {
      ...doc,
      creditsRemaining: balance - amount,
      packCreditsRemaining: doc.packCreditsRemaining - fromPacks,
    },
  };
}

export interface ConsumeRequest {
  feature: string;
  amount: number;
  /** Client-generated retry key → deterministic ledger id (replay-safe). */
  idempotencyKey: string;
}

const KEY_RE = /^[-\w]{8,128}$/;

/** Validate POST /credits/consume input; null = 400. */
export function parseConsumeBody(body: unknown): ConsumeRequest | null {
  if (typeof body !== "object" || body === null) return null;
  const source = body as Record<string, unknown>;
  const feature = source["feature"];
  const idempotencyKey = source["idempotencyKey"];
  const amount = source["amount"] ?? 1;
  if (typeof feature !== "string" || feature.length === 0 || feature.length > 64) return null;
  if (typeof idempotencyKey !== "string" || !KEY_RE.test(idempotencyKey)) return null;
  if (typeof amount !== "number" || !Number.isInteger(amount) || amount < 1 || amount > 1000) {
    return null;
  }
  return { feature, amount, idempotencyKey };
}

/** Deterministic ledger entry id — one entry per idempotency key, so a
 * retried request replays the recorded outcome instead of double-spending. */
export function consumeLedgerId(idempotencyKey: string): string {
  return `consume_${idempotencyKey}`;
}
