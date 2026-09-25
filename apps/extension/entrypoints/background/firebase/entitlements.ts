/**
 * The Firebase half of ../entitlements.ts: one onSnapshot listener on the
 * user's customers/{uid} document, which only the billing webhook writes.
 * Firestore serves its local cache while offline, so the last-known
 * snapshot keeps flowing (offline grace). No document means the free plan.
 */
import { normalizeSnapshot, type EntitlementSnapshot } from "@extensionstart/core-billing";
import { doc, onSnapshot } from "firebase/firestore";
import { db } from "@/utils/firebase";

export function watchEntitlements(uid: string, onChange: (snapshot: EntitlementSnapshot) => void): () => void {
  return onSnapshot(
    doc(db, "customers", uid),
    (snapshot) => onChange(normalizeSnapshot(snapshot.data())),
    // Keep serving the last-known snapshot. A permission error here means
    // the Firestore rules or the deploy are wrong.
    (error) => console.error("Entitlements watcher error:", error),
  );
}
