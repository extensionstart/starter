import { type ReactNode } from "react";
import { ToastProvider, Toaster } from "@extensionstart/ui";
import { PaidPlanNameProvider } from "@extensionstart/paywall/react"; // module:billing
import ErrorBoundary from "@/components/ErrorBoundary";
import { useApplyTheme } from "@/hooks/useTheme";
import { siteConfig } from "@/site.config"; // module:billing

/**
 * Everything around a hub page (components/HubPage.tsx): the crash
 * boundary, the toast stack, the theme on <html>, and the app-wide
 * providers. Keep it outermost. The content script sets up its own in
 * entrypoints/content/index.tsx.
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
