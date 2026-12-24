/**
 * Mirrors the signed-in user's entitlements into storage.local.entitlements,
 * where every surface reads them. Only the billing webhook writes them on the
 * server; this runs one watcher per user (the stack's `watchEntitlements`),
 * started again on every worker start.
 *
 * When `paid` differs from the stored snapshot (it may have changed while
 * the worker was stopped), the token is refreshed, so API calls carry the new
 * claim now instead of after the old token expires.
 */
import { ENTITLEMENTS_STORAGE_KEY, normalizeSnapshot, type EntitlementSnapshot } from "@extensionstart/core-billing";
import { backend } from "#backend";

let stopWatching: (() => void) | null = null;
let watchedUid: string | null = null;

/** The webhook sets the claim right after it writes the plan, so the new token waits a moment for it. */
const CLAIM_DELAY_MS = 3_000;

async function storeSnapshot(snapshot: EntitlementSnapshot): Promise<void> {
  // Both calls go out before any await, so a sign-out right after cannot come in between.
  const before = browser.storage.local.get(ENTITLEMENTS_STORAGE_KEY);
  void browser.storage.local.set({ [ENTITLEMENTS_STORAGE_KEY]: snapshot });
  if (normalizeSnapshot((await before)[ENTITLEMENTS_STORAGE_KEY]).paid === snapshot.paid) return;
  setTimeout(() => {
    backend.strategy.getToken(true).catch((err) => console.error("Token refresh after a plan change failed:", err));
  }, CLAIM_DELAY_MS);
}

backend.strategy.onAuthStateChanged((user) => {
  const uid = user?.uid ?? null;
  if (uid === watchedUid && stopWatching !== null) return; // a token refresh re-delivers the same user
  stopWatching?.();
  stopWatching = null;
  watchedUid = uid;
  if (uid === null) {
    void browser.storage.local.remove(ENTITLEMENTS_STORAGE_KEY);
    return;
  }
  stopWatching = backend.watchEntitlements(uid, (snapshot) => void storeSnapshot(snapshot));
});
