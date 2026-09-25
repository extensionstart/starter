/**
 * Firestore + Auth implementations of the entitlement ports.
 *
 * Layout:
 * - customers/{uid}                 — the entitlement doc (rules: read-own only,
 *                                     no client writes)
 * - billing_events/{eventId}        — processed-event dedupe markers
 *
 * Claims: `paid` is mirrored into custom claims, merged over existing claims
 * (setCustomUserClaims replaces the whole object). Clients force-refresh
 * their ID token when the customers doc changes.
 */
import { getAuth } from "firebase-admin/auth";
import { getFirestore, FieldValue } from "firebase-admin/firestore";
import { hydrateDoc, type ClaimsWriter, type EntitlementDoc, type EntitlementStore } from "./types.js";

export function createFirestoreEntitlementStore(): EntitlementStore {
  const db = getFirestore();
  return {
    async get(uid) {
      const snapshot = await db.doc(`customers/${uid}`).get();
      const data = snapshot.data();
      return data === undefined ? null : hydrateDoc(data);
    },
    // One transaction: the event's dedupe marker and its customers writes
    // commit together, and a concurrent /credits/consume transaction on the
    // same doc makes this one retry instead of losing either write.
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
    async setPaid(uid, paid) {
      const auth = getAuth();
      const user = await auth.getUser(uid);
      await auth.setCustomUserClaims(uid, { ...user.customClaims, paid });
    },
  };
}
