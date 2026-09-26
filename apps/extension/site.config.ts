/**
 * Single place to rebrand the extension. Every user-facing name,
 * email, and URL in the app reads from here — no copy placeholders in
 * components. The manifest (wxt.config.ts) consumes it too.
 */
export const siteConfig = {
  /** Product name — manifest name, HTML titles, UI copy. */
  name: "ExtensionStart",
  /** Store-listing / manifest description. */
  description: "Browser extension built with ExtensionStart",
  /**
   * Your support address: the account menu (copies on click). Set it to
   * yours; the kit's own value is ours.
   */
  supportEmail: "support@extensionstart.com",
  urls: {
    /**
     * Your help center or docs: the account menu's "Help & support". The
     * setup wizard sets it to your site's help center
     * (https://<your-site>/help/, apps/site); empty hides the item.
     */
    docs: "https://extensionstart.com/docs",
    /**
     * Your privacy policy, linked under the sign-in form. The setup wizard
     * sets it to https://<your-site>/privacy/; empty drops the line.
     */
    privacy: "https://extensionstart.com/privacy",
    // module:uninstall-feedback:start
    /** Your store listing — the uninstall page's reinstall button. Leave empty until first publish. */
    storeListing: "",
    // module:uninstall-feedback:end
    /**
     * Your website's welcome page, opened in a new tab on install, so your
     * site's analytics count installs. It gets ?v=<version>&b=<browser>,
     * nothing identifying (v=dev from `pnpm dev`). The site template ships
     * one (apps/site); the setup wizard sets this to
     * https://<your-site>/welcome/. Empty opens no page.
     */
    welcome: "",
  },
  // module:billing:start
  /**
   * Store-listing disclosures. `paidDisclosure` is the sentence the listing
   * must carry when paywall.config.ts sets `paidOnly: true` (Chrome Web
   * Store "Accepting Payment" policy: paid basic functionality must be
   * stated in the description). prep-store-submission prints it. Leave
   * empty for products with a free plan.
   */
  store: {
    paidDisclosure: "",
  },
  // module:billing:end
  /**
   * The first tab of the popup and side panel: your product. Name it after
   * what it does ("Notes", "Clips"); Account and Settings keep their names.
   */
  tabs: {
    home: "Home",
  },
  /**
   * When the popup and side panel ask for an account. Sign-in is never
   * required for a free feature: a wall in front of checkout always asks
   * first, and a feature with `signin: true` in paywall.config.ts asks on
   * click. This only decides the first screen of a signed-out user:
   *   "when-needed"   the hub opens on Home; the Account tab is the sign-in form (default)
   *   "first-screen"  the sign-in form is the whole surface until there is an account
   */
  auth: {
    signIn: "when-needed" as SignInPolicy,
  },
  /**
   * The plans the picker offers, in order. `lookupKey` names a price in your
   * provider (the seeds create the catalog in backend/payments/catalog.mjs),
   * `name` is yours. Amounts, currency, and billing period are never written
   * here: the background caches GET /billing/prices and the picker renders
   * what the provider will charge, so a price change needs no release.
   * Trials are configured in paywall.config.ts (`trial`).
   */
  pricing: {
    /**
     * What the paid plan is called wherever the UI names it: the walls
     * ("Upgrade to Pro"), the lock badge, the trial banner, the plan row and
     * chips. The plans below are the ways to buy it.
     */
    paidPlanName: "Pro",
    /**
     * The line under the checkout button: your refund policy, in your words.
     * Leave empty to show no line.
     */
    guarantee: "Not satisfied? Get a full refund within 30 days",
    plans: [
      { lookupKey: "premium_monthly", name: "Monthly" },
      { lookupKey: "premium_yearly", name: "Annual" },
      { lookupKey: "premium_lifetime", name: "Lifetime" },
    ],
  },
} as const;

/** First screen for a signed-out user; see `siteConfig.auth`. */
export type SignInPolicy = "when-needed" | "first-screen";

/**
 * The shape every pricing entry follows (the wizard's --billing-model
 * rewrite emits these too). The copy under the name and the button label
 * are derived from the provider's price ("Billed monthly", "Buy 500
 * credits"); `note` and `cta` override them. The amount cannot be overridden.
 */
export interface PricingPlan {
  /** Must match a price lookup key in your provider (backend/payments/catalog.mjs lists the seeded ones). */
  lookupKey: string;
  name: string;
  note?: string;
  cta?: string;
}
