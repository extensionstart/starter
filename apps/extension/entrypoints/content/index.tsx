import "~/assets/tailwind.css";

import { ToastProvider, Toaster } from "@extensionstart/ui";
import { PaidPlanNameProvider } from "@extensionstart/paywall/react"; // module:billing
import ErrorBoundary from "@/components/ErrorBoundary";
import PaywallOverlay from "@/components/PaywallOverlay"; // module:billing
import StatusCard from "@/components/content/StatusCard"; // module:billing
import { siteConfig } from "@/site.config"; // module:billing
import { mountShadowUi } from "@/utils/shadow-ui";
import { welcomeExcludePattern } from "@/utils/welcome";

// The extension's own Hosting origin (sign-in fallback page, checkout
// success/cancel, portal return): set by the wizard's Firebase step, empty
// until then. Read at build time, so the manifest carries the real origin.
const HOSTING_URL = import.meta.env.WXT_FIREBASE_HOSTING_URL;
// The Supabase stack's counterpart: the project origin serves the checkout
// return pages (/functions/v1/api/return/*) and the auth callback. Empty on
// Firebase clones, so nothing is added there.
const SUPABASE_URL = import.meta.env.WXT_SUPABASE_URL;
const WELCOME_EXCLUDE = welcomeExcludePattern();

export default defineContentScript({
  matches: ["https://*/*"],
  // Never inject into the pages the extension opens itself: a paywall (or
  // the status card) rendering over Google's account chooser or the payment
  // provider's checkout or customer portal blocks the user mid-flow. Keep
  // this list when narrowing `matches` for a real product, unless the
  // narrowed matches already exclude them.
  excludeMatches: [
    "*://accounts.google.com/*", // Google sign-in (web-auth-flow and the popup fallback)
    "*://*.stripe.com/*", // Stripe Checkout + customer portal
    // module:payments-polar:start
    "*://*.polar.sh/*", // Polar checkout + portal (sandbox included)
    // module:payments-polar:end
    // module:payments-paddle:start
    "*://*.paddle.com/*", // Paddle checkout
    // module:payments-paddle:end
    ...(HOSTING_URL ? [`${HOSTING_URL}/*`] : []),
    ...(SUPABASE_URL ? [`${SUPABASE_URL}/*`] : []),
    ...(WELCOME_EXCLUDE ? [WELCOME_EXCLUDE] : []), // the website welcome page (siteConfig.urls.welcome)
  ],
  cssInjectionMode: "ui",

  async main(ctx) {
    // Kit-standard shadow mount: the status card and the walls share one
    // isolated UI (and one theme watcher). Your on-page feature mounts here
    // too; for the page's own layout, WXT's createIntegratedUi is the inline
    // counterpart (https://extensionstart.com/docs/guides/content-scripts/).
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
