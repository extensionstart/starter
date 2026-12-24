/**
 * Checkout, the customer portal and credits, on either backend stack. They
 * run here, not in the popup: the popup closes when the provider's tab opens,
 * and the background finishes the flow anyway. The result reaches the UI
 * through entitlements.ts once the provider's webhook lands.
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
import { API_URL } from "@/utils/urls";

async function billingApi() {
  if (!API_URL) throw new Error("WXT_API_URL is not set: deploy the backend and set it");
  const token = await backend.strategy.getToken();
  if (!token) throw new Error("Sign in before purchasing");
  return { apiUrl: API_URL, idToken: token };
}

/**
 * Waits for the payment, 15 minutes at most: Chrome stops a worker after 30
 * idle seconds, and paying takes longer. Any extension API call starts the 30
 * seconds again. So an open side panel or web page shows the new plan by itself.
 */
async function awaitPayment(): Promise<void> {
  for (let i = 0; i < 36; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 25_000));
    await browser.runtime.getPlatformInfo();
  }
}

// The provider's page opens in a tab of its own and returns to the hosted
// /success, /cancel or /portal page, which the user closes.
onMessage("billingCheckout", async ({ lookupKey }) => {
  await browser.tabs.create({ url: await createCheckoutSession(await billingApi(), lookupKey) });
  void awaitPayment();
});

onMessage("billingPortal", async () => {
  await browser.tabs.create({ url: await createPortalSession(await billingApi()) });
  void awaitPayment();
});

/**
 * Spends credits on the server before a `{ credits: N }` feature runs (the
 * paywall engine calls this). The balance the server returns is stored right
 * away, so the top-up wall can show the moment it reaches 0.
 *
 * A failed request is sent once more with the same idempotency key: if the
 * first one committed before its answer was lost, the server replays that
 * outcome, so a use is neither denied nor charged twice. With no backend
 * reachable the balance is null, and the feature's caller gets an error. The
 * use is never queued: a queue would be free usage.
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
    console.warn("[billing] credits consume failed, so the feature does not run:", error);
    return { ok: false, balance: null };
  }
}
