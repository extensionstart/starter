import { useState } from "react";
import { useBillingState, useEntitlements } from "@extensionstart/core-billing/react";
import { useToast } from "@extensionstart/ui";
import { siteConfig } from "@/site.config";
import { sendMessage } from "@/utils/messaging";

/** The billing routes' error codes, in the user's words. The raw cause always goes to the console. */
const ERROR_COPY: Record<string, string> = {
  "plan unavailable": "This plan isn't available right now. Try another plan, or come back later.",
  "already subscribed": `You already have ${siteConfig.pricing.paidPlanName}. To change your plan, use Manage billing in Account.`,
  unauthenticated: "Your session has ended. Sign out, sign in again, then retry.",
  internal: "The billing server had a problem. Try again in a moment.",
};

function describeBillingError(cause: unknown): string {
  const message = cause instanceof Error ? cause.message : "";
  if (message in ERROR_COPY) return ERROR_COPY[message]!;
  // `pnpm dev` shows you the cause (a missing WXT_API_URL, a route that is not deployed).
  if (import.meta.env.DEV && message !== "") return message;
  return "Something went wrong. Check your connection and try again.";
}

/**
 * The one billing hook for UI surfaces. Entitlements stream from
 * storage.local (background/entitlements.ts is the single writer). Checkout
 * and the portal run in the background; once the provider's webhook lands,
 * the state here flips on its own, with no polling.
 */
export function useBilling() {
  const { loading, snapshot } = useEntitlements();
  const { state } = useBillingState();
  const toast = useToast();
  const [isProcessing, setIsProcessing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  /**
   * `notify` raises a snackbar for a caller with no place to show `error`
   * (the Account tab's Manage billing). The plan picker shows `error` by its
   * button, so checkout skips the snackbar, which would cover the dialog.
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
