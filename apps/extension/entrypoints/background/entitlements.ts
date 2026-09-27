/**
 * Mirrors the signed-in user's entitlements into storage.local.entitlements,
 * where every surface reads them. Only the billing webhook writes them on the
 * server; this runs one watcher per user (the stack's `watchEntitlements`),
 * started again on every worker start.
 *
 * When `paid` flips, the token is force-refreshed, so API calls carry the new
 * claim right away instead of after the old token expires.
 */
import { ENTITLEMENTS_STORAGE_KEY } from "@extensionstart/core-billing";
import { backend } from "#backend";

let stopWatching: (() => void) | null = null;
let watchedUid: string | null = null;
let lastPaid: boolean | null = null;

backend.strategy.onAuthStateChanged((user) => {
  const uid = user?.uid ?? null;
  if (uid === watchedUid && stopWatching !== null) return; // a token refresh re-delivers the same user
  stopWatching?.();
  stopWatching = null;
  watchedUid = uid;
  if (uid === null) {
    lastPaid = null;
    void browser.storage.local.remove(ENTITLEMENTS_STORAGE_KEY);
    return;
  }
  stopWatching = backend.watchEntitlements(uid, (snapshot) => {
    void browser.storage.local.set({ [ENTITLEMENTS_STORAGE_KEY]: snapshot });
    if (lastPaid !== null && lastPaid !== snapshot.paid) {
      backend.strategy.getToken(true).catch((err) => console.error("Token refresh after a plan change failed:", err));
    }
    lastPaid = snapshot.paid;
  });
});
