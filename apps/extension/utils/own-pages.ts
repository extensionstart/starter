/**
 * The pages the extension opens itself, as match patterns: Google's account
 * chooser, the payment provider's checkout and portal, the backend's hosted
 * pages and the website's welcome page. On-page UI there would cover the
 * page mid-flow, so a content script with broad `matches` spreads this list
 * into its `excludeMatches`:
 *
 *   excludeMatches: [...OWN_PAGES],
 *
 * WXT reads content-script options at build time, so the manifest carries
 * the real origins from your env and site.config.ts.
 */
import { FIREBASE_HOSTING_URL } from "@/utils/urls"; // module:backend-firebase
import { SUPABASE_URL } from "@/utils/urls"; // module:backend-supabase
import { welcomeExcludePattern } from "@/utils/welcome";

const WELCOME = welcomeExcludePattern();

export const OWN_PAGES: string[] = [
  "*://accounts.google.com/*", // Google sign-in (web-auth-flow and the popup fallback)
  // module:billing:start
  "*://*.stripe.com/*", // Stripe Checkout + customer portal
  // module:billing:end
  // module:payments-polar:start
  "*://*.polar.sh/*", // Polar checkout + portal (sandbox included)
  // module:payments-polar:end
  // module:payments-paddle:start
  "*://*.paddle.com/*", // Paddle checkout
  // module:payments-paddle:end
  ...(FIREBASE_HOSTING_URL ? [`${FIREBASE_HOSTING_URL}/*`] : []), // module:backend-firebase
  ...(SUPABASE_URL ? [`${SUPABASE_URL}/*`] : []), // module:backend-supabase
  ...(WELCOME ? [WELCOME] : []), // the website's welcome page (siteConfig.urls.welcome)
];
