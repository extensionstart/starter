/**
 * The Firebase half of ../entitlements.ts: one listener on the user's
 * customers/{uid} document, which only the billing webhook writes. No
 * document means the free plan, but only the server can say so: the cache of
 * a worker that starts offline is empty, and a paying user would lose the
 * plan until the network is back. The stored snapshot stays until then.
 */
import { normalizeSnapshot, type EntitlementSnapshot } from "@extensionstart/core-billing";
import { doc, onSnapshot } from "firebase/firestore";
import { db } from "@/utils/firebase";

export function watchEntitlements(uid: string, onChange: (snapshot: EntitlementSnapshot) => void): () => void {
  return onSnapshot(
    doc(db, "customers", uid),
    { includeMetadataChanges: true }, // reports the server's answer even when it matches the cache
    (snapshot) => {
      if (!snapshot.metadata.fromCache) onChange(normalizeSnapshot(snapshot.data()));
    },
    // The last-known snapshot stays. A permission error here means the
    // Firestore rules or the deploy are wrong.
    (error) => console.error("Entitlements watcher error:", error),
  );
}
