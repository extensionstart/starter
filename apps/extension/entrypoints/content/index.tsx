/**
 * The kit's on-page demo (module `on-page`, apps/extension/modules/on-page):
 * the status card and the page's walls on every https page. Remove it with
 * the setup wizard's On-page UI question (`pnpm create extstart --on-page no`)
 * when your product has no on-page UI: it is the manifest's only access to
 * websites.
 */
import "~/assets/tailwind.css";

import { ToastProvider, Toaster } from "@extensionstart/ui";
import { PaidPlanNameProvider } from "@extensionstart/paywall/react";
import ErrorBoundary from "@/components/ErrorBoundary";
import PaywallOverlay from "@/components/PaywallOverlay";
import StatusCard from "@/components/content/StatusCard";
import { siteConfig } from "@/site.config";
import { OWN_PAGES } from "@/utils/own-pages";
import { mountShadowUi } from "@/utils/shadow-ui";

export default defineContentScript({
  // `https://*/*` shows the demo UI on every page, and it is the widest access
  // a store reviewer sees: narrow it to the sites your product works on. Keep
  // the excludes, which keep on-page UI off the pages the extension opens
  // itself (Google's account chooser, checkout, the customer portal), where
  // it would block the user mid-flow.
  matches: ["https://*/*"],
  excludeMatches: [...OWN_PAGES],
  cssInjectionMode: "ui",

  async main(ctx) {
    // All on-page UI shares one isolated shadow root (and one theme watcher),
    // so your on-page feature mounts here too. For UI inside the page's own
    // layout, WXT's createIntegratedUi is the inline counterpart
    // (https://extensionstart.com/docs/guides/content-scripts/).
    await mountShadowUi(ctx, {
      name: "extensionstart-ui",
      render: (container) => (
        <ErrorBoundary fallback={null}>
          <PaidPlanNameProvider name={siteConfig.pricing.paidPlanName}>
            <ToastProvider>
              <StatusCard />
              <PaywallOverlay surface="page" />
              <Toaster container={container} />
            </ToastProvider>
          </PaidPlanNameProvider>
        </ErrorBoundary>
      ),
    });
  },
});
