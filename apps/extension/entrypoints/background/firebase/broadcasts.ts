/**
 * Background mirror of the broadcasts collection — same
 * single-writer pattern as auth/billing: one Firestore listener here,
 * every surface reads storage.local.broadcasts. Public collection, no auth
 * needed; Firestore serves its cache while offline.
 *
 * The whole collection, unordered: documents carry no creation time, so a
 * cap would keep an arbitrary subset (by document id) and could drop a new
 * notice. Delete retired broadcasts to keep it small.
 */
import { collection, onSnapshot } from "firebase/firestore";
import { db, firebaseConfigured } from "@/utils/firebase";
import { BROADCASTS_STORAGE_KEY, normalizeBroadcast, type Broadcast } from "@/utils/broadcasts";

// Placeholder-config guard: no Firebase project to read from yet — skip the
// listener entirely (background/auth.ts logs the one setup notice).
if (firebaseConfigured) {
  onSnapshot(
    collection(db, "broadcasts"),
    (snapshot) => {
      const broadcasts = snapshot.docs
        .map((doc) => normalizeBroadcast(doc.id, doc.data()))
        .filter((b): b is Broadcast => b !== null);
      void browser.storage.local.set({ [BROADCASTS_STORAGE_KEY]: broadcasts });
    },
    (error: { code?: string }) => {
      // Keep the last mirrored list (offline grace). permission-denied just
      // means the Firestore rules aren't deployed to this project yet — the
      // extension works fine without broadcasts.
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
