/**
 * The entitlement ports in memory, with what the Firestore and Supabase
 * stores guarantee: an event's writes and its dedupe marker commit together,
 * once.
 */
import type { ClaimsWriter, EntitlementDoc, EntitlementStore } from "../src/billing/types.js";

export function memoryPorts() {
  const docs = new Map<string, EntitlementDoc>();
  const processed = new Set<string>();
  /** Every claims write, in order. */
  const claimWrites: Array<[string, boolean]> = [];
  let docWrites = 0;
  let failNextClaim = false;

  const store: EntitlementStore = {
    get: async (uid) => docs.get(uid) ?? null,
    async applyEvent(eventId, writes) {
      if (processed.has(eventId)) return null;
      processed.add(eventId);
      const written: Array<{ uid: string; doc: EntitlementDoc }> = [];
      for (const { uid, mutate } of writes) {
        const next = mutate(docs.get(uid) ?? null);
        if (next === null) continue;
        docs.set(uid, next);
        docWrites += 1;
        written.push({ uid, doc: next });
      }
      return written;
    },
  };
  const claims: ClaimsWriter = {
    async setPaid(uid, paid) {
      if (failNextClaim) {
        failNextClaim = false;
        throw new Error("auth API unavailable");
      }
      claimWrites.push([uid, paid]);
    },
  };

  return {
    store,
    claims,
    docs,
    processed,
    claimWrites,
    /** Entitlement doc writes so far: a replay must add none. */
    docWrites: () => docWrites,
    /** The next claims write throws, as a failing auth API would. */
    failNextClaim: () => void (failNextClaim = true),
  };
}
