import "~/assets/tailwind.css";

import { ToastProvider, Toaster } from "@extensionstart/ui";
import { PaidPlanNameProvider } from "@extensionstart/paywall/react"; // module:paywall
import ErrorBoundary from "@/components/ErrorBoundary";
import PaywallOverlay from "@/components/PaywallOverlay"; // module:paywall
import StatusCard from "@/components/content/StatusCard"; // module:paywall
import { siteConfig } from "@/site.config"; // module:paywall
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
  // the status card) rendering over Google's account chooser, Stripe
  // Checkout, the customer portal or the Polar/Paddle checkout blocks the
  // user mid-flow. Keep this list when narrowing `matches` for a real
  // product, unless the narrowed matches already exclude them.
  excludeMatches: [
    "*://accounts.google.com/*", // Google sign-in (web-auth-flow and the popup fallback)
    "*://*.stripe.com/*", // Checkout + customer portal
    "*://*.polar.sh/*", // Polar checkout + portal (sandbox included)
    "*://*.paddle.com/*", // Paddle checkout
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
          {/* module:paywall:start */}
          <PaidPlanNameProvider name={siteConfig.pricing.paidPlanName}>
            {/* module:paywall:end */}
            <ToastProvider>
              <StatusCard /> {/* module:paywall */}
              <PaywallOverlay surface="page" /> {/* module:paywall */}
              <Toaster container={container} />
            </ToastProvider>
            {/* module:paywall:start */}
          </PaidPlanNameProvider>
          {/* module:paywall:end */}
        </ErrorBoundary>
      ),
    });
  },
});
