/**
 * The credit balance's pure transitions. The I/O lives in each backend's
 * consumeCredits port (POST /credits/consume) and in the webhook pipeline
 * (entitlements.ts).
 *
 * One visible balance, two counters: creditsRemaining is the whole balance
 * the client sees, packCreditsRemaining the purchased-pack part of it (the
 * rest is the metered plan's allowance, capped for display by
 * creditsAllowance). A consume spends the allowance first. Each paid
 * period's reset replaces only the allowance, so unused allowance expires
 * and packs roll over.
 *
 * The balance lives on the entitlement doc rather than in the provider's
 * credit features: those are built for invoicing and eventually consistent,
 * so they cannot answer "can this feature run right now".
 */
import type { CreditsOp, EntitlementDoc } from "./types.js";

/** Applies a webhook's credit op. Returns the same object when nothing changes, so the caller can skip the write. */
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
      // The subscription ended: the allowance goes, the packs stay.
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
 * Spends `amount`, allowance first, then packs; each backend runs this
 * inside its transaction. A credit feature needs a balance on every plan:
 * an account that never held credits (creditsRemaining null) has 0 and gets
 * the top-up answer, never a free run.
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
  /** The client's retry key. A repeated key replays the recorded outcome. */
  idempotencyKey: string;
}

const IDEMPOTENCY_KEY = /^[-\w]{8,128}$/;

/** The POST /credits/consume body, or null (a 400) when it is malformed. */
export function parseConsumeBody(body: unknown): ConsumeRequest | null {
  if (typeof body !== "object" || body === null) return null;
  const source = body as Record<string, unknown>;
  const feature = source["feature"];
  const idempotencyKey = source["idempotencyKey"];
  const amount = source["amount"] ?? 1;
  if (typeof feature !== "string" || feature.length === 0 || feature.length > 64) return null;
  if (typeof idempotencyKey !== "string" || !IDEMPOTENCY_KEY.test(idempotencyKey)) return null;
  if (typeof amount !== "number" || !Number.isInteger(amount) || amount < 1 || amount > 1000) {
    return null;
  }
  return { feature, amount, idempotencyKey };
}

/** The ledger entry id for an idempotency key: one entry per key, so a retry replays instead of spending twice. */
export function consumeLedgerId(idempotencyKey: string): string {
  return `consume_${idempotencyKey}`;
}
