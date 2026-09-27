/**
 * Your product's names, links and copy, in one place. Every user-facing name,
 * email and URL in the extension reads from here, and so does the manifest
 * (wxt.config.ts), so rebranding never means hunting through components.
 */
export const siteConfig = {
  /** The product name: the manifest, page titles and UI copy. */
  name: "ExtensionStart",
  /** The manifest and store listing description. */
  description: "Browser extension built with ExtensionStart",
  /** Your support address, shown in the account menu (a click copies it). Replace the kit's own. */
  supportEmail: "support@extensionstart.com",
  urls: {
    /**
     * Your help center, linked from the account menu's "Help & support". The
     * wizard points it at your website's help center (https://<your-site>/help/).
     * Empty hides the item.
     */
    docs: "https://extensionstart.com/docs",
    /**
     * Your privacy policy, linked under the sign-in form. The wizard points it
     * at https://<your-site>/privacy/. Empty hides the link.
     */
    privacy: "https://extensionstart.com/privacy",
    // module:uninstall-feedback:start
    /** Your store listing, for the uninstall page's reinstall button. Fill it in after your first publish. */
    storeListing: "",
    // module:uninstall-feedback:end
    /**
     * Your website's welcome page, opened in a new tab on install so your site's
     * analytics count installs. It gets ?v=<version>&b=<browser> and nothing that
     * identifies the user (v=dev under `pnpm dev`). The website template ships
     * this page, and the wizard points it at https://<your-site>/welcome/.
     * Empty opens nothing.
     */
    welcome: "",
  },
  // module:billing:start
  /**
   * Store listing text. When paywall.config.ts sets `paidOnly: true`, the
   * Chrome Web Store requires your description to say that basic features are
   * paid: put that sentence in `paidDisclosure` (prep-store-submission prints
   * it). Leave it empty if you have a free plan.
   */
  store: {
    paidDisclosure: "",
  },
  // module:billing:end
  /**
   * The first tab the extension opens on is your product. Name it after
   * what it does ("Notes", "Clips"). The Account and Settings tabs keep their names.
   */
  tabs: {
    home: "Home",
  },
  // module:billing:start
  // A free feature never asks for an account. Checkout always asks first, and
  // so does a feature with `signin: true` in paywall.config.ts.
  // module:billing:end
  /**
   * What a signed-out user sees first when they open the extension:
   *   "when-needed"   your Home tab; the Account tab holds the sign-in form (default)
   *   "first-screen"  the sign-in form, until they have an account
   */
  auth: {
    signIn: "when-needed" as SignInPolicy,
  },
  // module:billing:start
  /**
   * The plans the upgrade dialog offers, in order. `lookupKey` names a price at
   * your payment provider (backend/payments/catalog.mjs lists the ones the seed
   * scripts create); `name` is what the dialog calls it. Amounts, currency and
   * billing period never live here: the extension fetches them from your
   * backend, so changing a price needs no release. Trials are set in
   * paywall.config.ts.
   */
  pricing: {
    /** What the paid plan is called everywhere in the UI ("Upgrade to Pro", the lock badge, the plan row). */
    paidPlanName: "Pro",
    /** The line under the checkout button: your refund policy, in your words. Empty hides it. */
    guarantee: "Not satisfied? Get a full refund within 30 days",
    plans: [
      { lookupKey: "premium_monthly", name: "Monthly" },
      { lookupKey: "premium_yearly", name: "Annual" },
      { lookupKey: "premium_lifetime", name: "Lifetime" },
    ],
  },
  // module:billing:end
} as const;

/** What a signed-out user sees first; see `siteConfig.auth`. */
export type SignInPolicy = "when-needed" | "first-screen";

// module:billing:start
/**
 * One entry in `pricing.plans` (the wizard's billing model question writes
 * these too). The text under the name and the button label come from the
 * provider's price ("Billed monthly", "Buy 500 credits"); `note` and `cta`
 * replace them. The amount always comes from the provider.
 */
export interface PricingPlan {
  /** A price lookup key at your payment provider. */
  lookupKey: string;
  name: string;
  note?: string;
  cta?: string;
}
// module:billing:end
