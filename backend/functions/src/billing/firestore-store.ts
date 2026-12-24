/**
 * The entitlement and credit ports on Firestore and Firebase Auth.
 * customers/{uid} holds the entitlement doc (firestore.rules: its owner
 * reads it, no client writes), customers/{uid}/credit_ledger the spends, and
 * billing_events/{eventId} the processed-event markers.
 */
import { getAuth } from "firebase-admin/auth";
import { getFirestore, FieldValue } from "firebase-admin/firestore";
import type { ConsumeResult } from "../routes.js";
import { consumeFromDoc, consumeLedgerId, type ConsumeRequest } from "./credits.js";
import { hydrateDoc, type ClaimsWriter, type EntitlementDoc, type EntitlementStore } from "./types.js";

export function createFirestoreEntitlementStore(): EntitlementStore {
  const db = getFirestore();
  return {
    async get(uid) {
      const snapshot = await db.doc(`customers/${uid}`).get();
      const data = snapshot.data();
      return data === undefined ? null : hydrateDoc(data);
    },
    // The event's marker and its customers writes commit in one transaction.
    // A concurrent /credits/consume on the same doc makes Firestore retry
    // this one, so neither write is lost.
    async applyEvent(eventId, writes) {
      const marker = db.doc(`billing_events/${eventId}`);
      const refs = writes.map(({ uid }) => db.doc(`customers/${uid}`));
      return db.runTransaction(async (tx) => {
        const [markerSnapshot, ...snapshots] = await tx.getAll(marker, ...refs);
        if (markerSnapshot?.exists === true) return null;
        const written: Array<{ uid: string; doc: EntitlementDoc }> = [];
        writes.forEach(({ uid, mutate }, index) => {
          const data = snapshots[index]?.data();
          const next = mutate(data === undefined ? null : hydrateDoc(data));
          const ref = refs[index];
          if (next === null || ref === undefined) return;
          tx.set(ref, next);
          written.push({ uid, doc: next });
        });
        tx.set(marker, { processedAt: FieldValue.serverTimestamp() });
        return written;
      });
    },
  };
}

export function createAuthClaimsWriter(): ClaimsWriter {
  return {
    // setCustomUserClaims replaces every claim, so `paid` is merged over the
    // existing ones. Clients refresh their ID token when the customers doc changes.
    async setPaid(uid, paid) {
      const auth = getAuth();
      const { users } = await auth.getUsers([{ uid }]);
      const user = users[0];
      if (user === undefined) return; // The account was deleted. Its subscription still sends events.
      await auth.setCustomUserClaims(uid, { ...user.customClaims, paid });
    },
  };
}

/**
 * Spends credits. The ledger entry (consume_<key>) and the spent doc commit
 * in one transaction, so a retried key finds its entry and replays it.
 */
export function consumeFirestoreCredits(uid: string, request: ConsumeRequest): Promise<ConsumeResult> {
  const db = getFirestore();
  const customerRef = db.doc(`customers/${uid}`);
  const ledgerRef = customerRef.collection("credit_ledger").doc(consumeLedgerId(request.idempotencyKey));
  return db.runTransaction(async (tx) => {
    const [ledgerSnapshot, customerSnapshot] = await tx.getAll(ledgerRef, customerRef);
    if (ledgerSnapshot?.exists === true) {
      const entry = ledgerSnapshot.data() as { balanceAfter: number; allowance: number | null };
      return { ok: true, balance: entry.balanceAfter, allowance: entry.allowance };
    }
    const doc = hydrateDoc(customerSnapshot?.data());
    const outcome = consumeFromDoc(doc, request.amount);
    if (!outcome.ok) return { ok: false, balance: outcome.balance, allowance: doc.creditsAllowance };
    tx.set(customerRef, outcome.doc);
    tx.set(ledgerRef, {
      type: "consume",
      feature: request.feature,
      amount: request.amount,
      balanceAfter: outcome.doc.creditsRemaining,
      allowance: outcome.doc.creditsAllowance,
      at: FieldValue.serverTimestamp(),
    });
    return { ok: true, balance: outcome.doc.creditsRemaining, allowance: outcome.doc.creditsAllowance };
  });
}
