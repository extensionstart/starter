/**
 * The kit's template catalog, one list for every provider's seed
 * (<provider>/seed-products.mjs) and for the wizard test that checks
 * every lookup key a billing model sells is seeded.
 *
 * It is a SUPERSET of the monetization models the wizard offers
 * (subscription, lifetime-only, hybrid-credits, credits-only): seeding is
 * idempotent by lookup key and unused plans are harmless, so every clone
 * seeds the same catalog and site.config.ts decides which keys the picker
 * sells. Amounts are only the seed defaults. The backend resolves plans by
 * lookup key and the picker shows the provider's amount, so a price edited
 * in the dashboard needs no change here.
 *
 * Credit amounts ride in `metadata` as strings, the way every provider
 * stores them: `credits` on packs, `monthly_credits` on the metered plan.
 * The backend reads them from the provider, never from the client.
 */

export const CURRENCY = "usd";

/**
 * The products a provider groups prices under (Stripe does); a provider
 * that sells one product per plan uses each plan's `name` instead.
 */
export const PRODUCTS = {
  premium: { name: "Premium", description: "ExtensionStart Premium — all paid features" },
  credit_pack: { name: "Credit Pack", description: "Top-up credits — roll over, never expire" },
};

/**
 * @typedef {{
 *   lookupKey: string,
 *   product: keyof typeof PRODUCTS,
 *   name: string,
 *   amount: number,
 *   interval: "month" | "year" | null,
 *   metadata?: Record<string, string>,
 * }} CatalogPlan
 * `amount` is in cents; `interval` null is a one-time price. `name` is the
 * product name on a provider where each plan is its own product.
 */

/** @type {CatalogPlan[]} */
export const PLANS = [
  { lookupKey: "premium_monthly", product: "premium", name: "Premium Monthly", amount: 499, interval: "month" },
  { lookupKey: "premium_yearly", product: "premium", name: "Premium Yearly", amount: 3999, interval: "year" },
  { lookupKey: "premium_lifetime", product: "premium", name: "Premium Lifetime", amount: 9900, interval: null },
  // Hybrid-credits plan: a subscription with a monthly credit allowance.
  {
    lookupKey: "premium_metered_monthly",
    product: "premium",
    name: "Premium Metered Monthly",
    amount: 999,
    interval: "month",
    metadata: { monthly_credits: "1000" },
  },
  {
    lookupKey: "credits_pack_small",
    product: "credit_pack",
    name: "Credit Pack (500)",
    amount: 499,
    interval: null,
    metadata: { credits: "500" },
  },
  {
    lookupKey: "credits_pack_large",
    product: "credit_pack",
    name: "Credit Pack (2000)",
    amount: 1499,
    interval: null,
    metadata: { credits: "2000" },
  },
];
