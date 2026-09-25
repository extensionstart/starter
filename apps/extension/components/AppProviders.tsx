import { type ReactNode } from "react";
import { ToastProvider, Toaster } from "@extensionstart/ui";
import { PaidPlanNameProvider } from "@extensionstart/paywall/react"; // module:paywall
import ErrorBoundary from "@/components/ErrorBoundary";
import { useApplyTheme } from "@/hooks/useTheme";
import { siteConfig } from "@/site.config"; // module:paywall

/**
 * One wrapper per surface root: crash boundary, toast stack, theme
 * application, and the paid plan's name for the paywall UI. Keep it
 * outermost in every entrypoint main.
 */
export default function AppProviders({ children }: { children: ReactNode }) {
  useApplyTheme();
  return (
    <ErrorBoundary>
      {/* module:paywall:start */}
      <PaidPlanNameProvider name={siteConfig.pricing.paidPlanName}>
        {/* module:paywall:end */}
        <ToastProvider>
          {children}
          <Toaster />
        </ToastProvider>
        {/* module:paywall:start */}
      </PaidPlanNameProvider>
      {/* module:paywall:end */}
    </ErrorBoundary>
  );
}
