import { type ReactNode } from "react";
import { ToastProvider, Toaster } from "@extensionstart/ui";
import { PaidPlanNameProvider } from "@extensionstart/paywall/react"; // module:billing
import ErrorBoundary from "@/components/ErrorBoundary";
import { useApplyTheme } from "@/hooks/useTheme";
import { siteConfig } from "@/site.config"; // module:billing

/**
 * One wrapper per surface root: crash boundary, toast stack, theme
 * application, and the paid plan's name for the paywall UI. Keep it
 * outermost in every entrypoint main.
 */
export default function AppProviders({ children }: { children: ReactNode }) {
  useApplyTheme();
  return (
    <ErrorBoundary>
      {/* module:billing:start */}
      <PaidPlanNameProvider name={siteConfig.pricing.paidPlanName}>
        {/* module:billing:end */}
        <ToastProvider>
          {children}
          <Toaster />
        </ToastProvider>
        {/* module:billing:start */}
      </PaidPlanNameProvider>
      {/* module:billing:end */}
    </ErrorBoundary>
  );
}
