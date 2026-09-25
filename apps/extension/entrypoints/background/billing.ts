/**
 * Checkout, the customer portal and credits, on either backend stack.
 * They run here, not in the popup: the popup closes when the provider's tab
 * opens, and the background finishes the flow regardless. entitlements.ts
 * mirrors the result into storage.local.entitlements once the webhook lands.
 */
import {
  consumeCredits,
  createCheckoutSession,
  createPortalSession,
  normalizeSnapshot,
  ENTITLEMENTS_STORAGE_KEY,
} from "@extensionstart/core-billing";
import { backend } from "#backend";
import { onMessage } from "@/utils/messaging";
import { openTrackedCheckoutTab, registerCheckoutTabAutoClose } from "@/utils/checkout-tabs";

const API_URL = import.meta.env.WXT_API_URL;

async function billingApi() {
  if (!API_URL) throw new Error("WXT_API_URL is not set: deploy the backend and set it");
  const token = await backend.strategy.getToken();
  if (!token) throw new Error("Sign in before purchasing");
  return { apiUrl: API_URL, idToken: token };
}

// Top level: re-registered on every worker wake, so a checkout that outlives
// the worker still gets its tab closed (utils/checkout-tabs.ts).
registerCheckoutTabAutoClose();

onMessage("billingCheckout", async ({ lookupKey }) => {
  await openTrackedCheckoutTab(await createCheckoutSession(await billingApi(), lookupKey));
});

onMessage("billingPortal", async () => {
  // Tracked like checkout: the portal's "Return to …" link lands on the
  // hosted /portal page, which is then closed for the user.
  await openTrackedCheckoutTab(await createPortalSession(await billingApi()));
});

/**
 * Credit features consume BEFORE they run (a server-authoritative
 * decrement; called by the paywall engine for `{ credits: N }` features).
 * The balance the server returns is written to storage right away, so the
 * top-up wall can fire the instant it hits 0; the watcher confirms the same
 * value moments later.
 *
 * A failed request is sent once more with the same idempotency key: one
 * that committed on the server before the answer was lost replays its
 * recorded outcome, so a paid use is neither denied nor charged twice.
 *
 * Offline policy: DENY, don't queue. A metered feature needs the backend to
 * do its work anyway, and an offline queue would be a client-side "free
 * usage" lever, exactly what the credits model must not have.
 */
export async function consumeFeatureCredits(
  feature: string,
  amount: number,
): Promise<{ ok: boolean; balance: number | null }> {
  try {
    const api = await billingApi();
    const request = { feature, amount, idempotencyKey: crypto.randomUUID() };
    const result = await consumeCredits(api, request).catch(() => consumeCredits(api, request));
    if (result.balance !== null) {
      const stored = await browser.storage.local.get(ENTITLEMENTS_STORAGE_KEY);
      const snapshot = normalizeSnapshot(stored[ENTITLEMENTS_STORAGE_KEY]);
      await browser.storage.local.set({
        [ENTITLEMENTS_STORAGE_KEY]: {
          ...snapshot,
          creditsRemaining: result.balance,
          creditsAllowance: result.allowance,
        },
      });
    }
    return { ok: result.ok, balance: result.balance };
  } catch (error) {
    console.warn("[billing] credits consume failed:", error);
    return { ok: false, balance: null }; // unreachable: deny, never queue
  }
}
