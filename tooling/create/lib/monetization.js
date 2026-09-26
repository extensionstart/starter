/**
 * Monetization-model picker: pure string transforms over
 * site.config.ts (unit tested in test/monetization.test.js); the wizard
 * reads/writes the file.
 *
 * The models rewrite the plan list in site.config.ts (which lookup keys the
 * picker offers, with their display names) and pick a paywall-recipe
 * default. Amounts are never written: the picker renders what the provider
 * returns from GET /billing/prices, so nothing here can drift from the
 * catalog in backend/payments/catalog.mjs that every provider's seed reads.
 * The catalog stays a SUPERSET of every model: seeding is idempotent by
 * lookup key and unused products are harmless, so no per-model seed
 * pruning; the wizard just tells the buyer which lookup keys their model
 * sells.
 */

/** @typedef {{ lookupKey: string, name: string, note?: string, cta?: string }} Plan */

const SUBSCRIPTION_PLANS = [
  { lookupKey: "premium_monthly", name: "Monthly" },
  { lookupKey: "premium_yearly", name: "Annual" },
  { lookupKey: "premium_lifetime", name: "Lifetime" },
];

const PACK_PLANS = [
  { lookupKey: "credits_pack_small", name: "Credit Pack" },
  { lookupKey: "credits_pack_large", name: "Credit Pack XL" },
];

/** The billing-model answer that drops billing: no payments, no paywall. */
export const FREE = "free";

export const BILLING_MODELS = {
  subscription: {
    hint: "monthly, yearly, lifetime",
    recipe: "freemium",
    plans: SUBSCRIPTION_PLANS,
  },
  "lifetime-only": {
    hint: "one purchase, nothing recurring",
    recipe: "freemium",
    plans: SUBSCRIPTION_PLANS.filter((p) => p.lookupKey === "premium_lifetime"),
  },
  "hybrid-credits": {
    hint: "subscription with monthly credits, plus top-up packs",
    recipe: "credits",
    plans: [{ lookupKey: "premium_metered_monthly", name: "Monthly" }, ...PACK_PLANS],
  },
  "credits-only": {
    hint: "prepaid credit packs, no subscription",
    recipe: "credits",
    plans: PACK_PLANS,
  },
};

/**
 * Serialize plans in the site.config.ts single-line-object style.
 * @param {Plan[]} plans
 * @param {string} indent of the `plans:` key
 */
export function formatPlans(plans, indent = "    ") {
  const inner = `${indent}  `;
  const lines = plans.map((plan) => {
    const fields = [`lookupKey: ${JSON.stringify(plan.lookupKey)}`, `name: ${JSON.stringify(plan.name)}`];
    if (plan.note !== undefined) fields.push(`note: ${JSON.stringify(plan.note)}`);
    if (plan.cta !== undefined) fields.push(`cta: ${JSON.stringify(plan.cta)}`);
    return `${inner}{ ${fields.join(", ")} },`;
  });
  return `${indent}plans: [\n${lines.join("\n")}\n${indent}],`;
}

// The plans array: `plans: [` … a closing `],` at the SAME indentation.
const PLANS_RE = /^([ \t]*)plans:\s*\[[\s\S]*?^\1\],/m;

/**
 * The model the plans in site.config.ts sell, matched by lookup keys (the
 * names and the order are the buyer's to change); null when the keys match
 * no model (hand-edited plans).
 * @param {string} siteSource content of apps/extension/site.config.ts
 * @returns {string | null}
 */
export function detectBillingModel(siteSource) {
  const block = PLANS_RE.exec(siteSource)?.[0];
  if (block === undefined) return null;
  const keys = [...block.matchAll(/lookupKey:\s*"([^"]*)"/g)].map((m) => m[1]).sort();
  for (const [name, model] of Object.entries(BILLING_MODELS)) {
    const sold = model.plans.map((p) => p.lookupKey).sort();
    if (sold.length === keys.length && sold.every((key, i) => key === keys[i])) return name;
  }
  return null;
}

/**
 * Rewrite the `plans: [...]` array inside site.config.ts for the chosen
 * model. Idempotent; throws on unknown models or an unrecognizable file.
 * @param {string} siteSource content of apps/extension/site.config.ts
 * @param {string} modelName key of BILLING_MODELS
 * @returns {{ output: string, changed: boolean }}
 */
export function applyBillingModel(siteSource, modelName) {
  const model = BILLING_MODELS[modelName];
  if (!model) {
    throw new Error(`Unknown billing model "${modelName}". Available: ${Object.keys(BILLING_MODELS).join(", ")}`);
  }
  const match = PLANS_RE.exec(siteSource);
  if (!match) throw new Error("`plans: [...]` array not found in site.config.ts");
  const replacement = formatPlans(model.plans, match[1]);
  const output = siteSource.slice(0, match.index) + replacement + siteSource.slice(match.index + match[0].length);
  return { output, changed: output !== siteSource };
}
