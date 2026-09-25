import { useState } from "react";
import { useBillingState, useEntitlements } from "@extensionstart/core-billing/react";
import { useToast } from "@extensionstart/ui";
import { siteConfig } from "@/site.config";
import { sendMessage } from "@/utils/messaging";

/**
 * Server error codes the billing routes answer with, in the user's words.
 * Anything else (a client-side "Sign in before purchasing", a missing
 * WXT_API_URL) is shown as is; the raw cause always goes to the console.
 */
const ERROR_COPY: Record<string, string> = {
  "plan unavailable": "This plan isn't available right now. Try another plan, or come back later.",
  "already subscribed": `You already have ${siteConfig.pricing.paidPlanName}. To change your plan, use Manage billing in Account.`,
  internal: "Checkout couldn't start. Try again in a moment.",
};

function describeBillingError(cause: unknown): string {
  const message = cause instanceof Error ? cause.message : "";
  if (message === "") return "Something went wrong";
  return ERROR_COPY[message] ?? message;
}

/**
 * The one billing hook for UI surfaces. Entitlements stream from
 * storage.local (the stack's entitlements watcher is the single writer).
 * Checkout and the portal run in the background; once the provider's
 * webhook lands, the state here flips on its own, no polling.
 */
export function useBilling() {
  const { loading, snapshot } = useEntitlements();
  const { state } = useBillingState();
  const toast = useToast();
  const [isProcessing, setIsProcessing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  /**
   * `notify` raises a snackbar for callers with no place to show `error`
   * (the Account tab's Manage billing). The plan picker shows `error` next
   * to its button, so checkout does not repeat it in a snackbar that would
   * cover the dialog.
   */
  const run = async (action: () => Promise<unknown>, notify: boolean) => {
    setIsProcessing(true);
    setError(null);
    try {
      await action();
    } catch (cause) {
      const message = describeBillingError(cause);
      setError(message);
      if (notify) toast.add({ title: message, type: "danger" });
      console.error("Billing action failed:", cause);
    } finally {
      setIsProcessing(false);
    }
  };

  return {
    loading,
    snapshot,
    paid: snapshot.paid,
    state,
    isProcessing,
    error,
    openCheckout: (lookupKey: string) => run(() => sendMessage("billingCheckout", { lookupKey }), false),
    openPortal: () => run(() => sendMessage("billingPortal"), true),
  };
}
