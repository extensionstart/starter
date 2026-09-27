/**
 * The catalog every provider's seed creates (<provider>/seed-products.mjs).
 * It holds the plans of every billing model the wizard offers: seeding is
 * idempotent by lookup key and an unused plan is harmless, so every clone
 * seeds the same list and site.config.ts decides which keys the picker
 * sells. The amounts are only defaults. The backend resolves plans by
 * lookup key and the picker shows the provider's amount, so a price you
 * change in the dashboard needs no change here.
 *
 * Credit amounts go in `metadata` as strings, the way every provider stores
 * them: `credits` on packs, `monthly_credits` on the metered plan. The
 * backend reads them from the provider, never from the client.
 */

export const CURRENCY = "usd";

/**
 * The products a provider groups its prices under; a provider with one
 * product per plan uses each plan's `name` instead.
 * Customers see these names at checkout, so rename them to suit your product.
 */
export const PRODUCTS = {
  premium: { name: "Premium", description: "All paid features" },
  credit_pack: { name: "Credit Pack", description: "Top-up credits that roll over and never expire" },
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
  // The hybrid-credits plan: a subscription with a monthly credit allowance.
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
