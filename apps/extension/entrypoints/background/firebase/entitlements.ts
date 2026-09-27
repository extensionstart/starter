/**
 * The Firebase half of ../entitlements.ts: one listener on the user's
 * customers/{uid} document, which only the billing webhook writes. Firestore
 * serves its cache while offline, so the last-known snapshot keeps flowing.
 * No document means the free plan.
 */
import { normalizeSnapshot, type EntitlementSnapshot } from "@extensionstart/core-billing";
import { doc, onSnapshot } from "firebase/firestore";
import { db } from "@/utils/firebase";

export function watchEntitlements(uid: string, onChange: (snapshot: EntitlementSnapshot) => void): () => void {
  return onSnapshot(
    doc(db, "customers", uid),
    (snapshot) => onChange(normalizeSnapshot(snapshot.data())),
    // The last-known snapshot stays. A permission error here means the
    // Firestore rules or the deploy are wrong.
    (error) => console.error("Entitlements watcher error:", error),
  );
}
