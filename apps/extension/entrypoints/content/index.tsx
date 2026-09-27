import "~/assets/tailwind.css";

import { ToastProvider, Toaster } from "@extensionstart/ui";
import { PaidPlanNameProvider } from "@extensionstart/paywall/react"; // module:billing
import ErrorBoundary from "@/components/ErrorBoundary";
import PaywallOverlay from "@/components/PaywallOverlay"; // module:billing
import StatusCard from "@/components/content/StatusCard"; // module:billing
import { siteConfig } from "@/site.config"; // module:billing
import { mountShadowUi } from "@/utils/shadow-ui";
// Read at build time, so the manifest carries your real origins.
import { FIREBASE_HOSTING_URL as HOSTING_URL } from "@/utils/urls"; // module:backend-firebase
import { SUPABASE_URL } from "@/utils/urls"; // module:backend-supabase
import { welcomeExcludePattern } from "@/utils/welcome";

const WELCOME_EXCLUDE = welcomeExcludePattern();

export default defineContentScript({
  matches: ["https://*/*"],
  // `https://*/*` shows the demo UI on every page, and it is the widest access
  // a store reviewer sees: narrow it to the sites your product works on. Keep
  // the excludes, which keep on-page UI off the pages the extension opens
  // itself (Google's account chooser, checkout, the customer portal), where
  // it would block the user mid-flow.
  excludeMatches: [
    "*://accounts.google.com/*", // Google sign-in (web-auth-flow and the popup fallback)
    "*://*.stripe.com/*", // Stripe Checkout + customer portal
    // module:payments-polar:start
    "*://*.polar.sh/*", // Polar checkout + portal (sandbox included)
    // module:payments-polar:end
    // module:payments-paddle:start
    "*://*.paddle.com/*", // Paddle checkout
    // module:payments-paddle:end
    ...(HOSTING_URL ? [`${HOSTING_URL}/*`] : []), // module:backend-firebase
    ...(SUPABASE_URL ? [`${SUPABASE_URL}/*`] : []), // module:backend-supabase
    ...(WELCOME_EXCLUDE ? [WELCOME_EXCLUDE] : []), // the website welcome page (siteConfig.urls.welcome)
  ],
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
          {/* module:billing:start */}
          <PaidPlanNameProvider name={siteConfig.pricing.paidPlanName}>
            {/* module:billing:end */}
            <ToastProvider>
              <StatusCard /> {/* module:billing */}
              <PaywallOverlay surface="page" /> {/* module:billing */}
              <Toaster container={container} />
            </ToastProvider>
            {/* module:billing:start */}
          </PaidPlanNameProvider>
          {/* module:billing:end */}
        </ErrorBoundary>
      ),
    });
  },
});
