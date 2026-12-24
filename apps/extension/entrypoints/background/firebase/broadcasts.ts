/**
 * Mirrors the public `broadcasts` collection into storage.local.broadcasts,
 * where every surface reads it: one Firestore listener, no auth needed. The
 * stored list stays until the server answers: the cache of a worker that
 * starts offline is empty.
 *
 * It reads the whole collection, unordered: documents carry no creation
 * time, so a cap could drop a new notice. Delete retired broadcasts to keep
 * it small.
 */
import { collection, onSnapshot } from "firebase/firestore";
import { db, firebaseConfigured } from "@/utils/firebase";
import { BROADCASTS_STORAGE_KEY, normalizeBroadcast, type Broadcast } from "@/utils/broadcasts";

// No listener until Firebase is configured (auth.ts logs the setup hint).
if (firebaseConfigured) {
  onSnapshot(
    collection(db, "broadcasts"),
    { includeMetadataChanges: true }, // reports the server's answer even when it matches the cache
    (snapshot) => {
      if (snapshot.metadata.fromCache) return;
      const broadcasts = snapshot.docs
        .map((doc) => normalizeBroadcast(doc.id, doc.data()))
        .filter((b): b is Broadcast => b !== null);
      void browser.storage.local.set({ [BROADCASTS_STORAGE_KEY]: broadcasts });
    },
    (error: { code?: string }) => {
      // The last mirrored list stays. permission-denied means the Firestore
      // rules are not deployed to this project yet; the rest of the
      // extension works without broadcasts.
      if (error.code === "permission-denied") {
        console.warn(
          "Broadcasts disabled: Firestore rules not deployed. Run `pnpm firebase:deploy` in backend/functions (see https://extensionstart.com/docs/guides/broadcasts/).",
        );
      } else {
        console.warn("Broadcasts watcher error:", error);
      }
    },
  );
}
