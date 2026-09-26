/**
 * Seed the kit's pricing models on Paddle Billing (`pnpm seed:paddle`).
 * The key comes from the PADDLE_API_KEY env var, or Firebase Secret Manager
 * when unset (`firebase functions:secrets:set PADDLE_API_KEY`).
 * PADDLE_SANDBOX=true targets the sandbox seller account. It and
 * BILLING_TRIAL_DAYS follow the deploy's settings: the environment, else
 * backend/functions/.env on the Firebase stack (../deploy-env.mjs).
 *
 * The catalog is ../catalog.mjs (shared with the other providers' seeds),
 * adapted to Paddle's model:
 *   - two products (Premium, Credit Pack), prices carry the plans; the
 *     kit's lookup key lives in price custom_data (Paddle has no
 *     lookup_key field).
 *   - trials are PRICE config, so while BILLING_TRIAL_DAYS is above 0
 *     (it must match a `trial: { days, card: true }` in paywall.config.ts)
 *     every recurring plan seeds two variants: the cardless-trial price
 *     (custom_data.trial = "true") and the base price the backend uses for
 *     trial-ineligible users, and for everyone while BILLING_TRIAL_DAYS is
 *     0. At 0 or unset, the seed creates only the base price.
 *   - credit amounts (`credits` / `monthly_credits`) live in price
 *     custom_data — the backend copies them into transaction custom_data,
 *     never trusting client input.
 *
 * Idempotent by custom_data lookup_key + trial flag: existing prices are
 * never touched (change amounts freely in the dashboard; the picker shows
 * the amount Paddle returns).
 */
import process from "node:process";
import { CURRENCY, PLANS, PRODUCTS } from "../catalog.mjs";
import { fail, loadDeployEnv, providerSecret, trialDays } from "../deploy-env.mjs";

loadDeployEnv();
const TRIAL_DAYS = trialDays();
const apiKey = await providerSecret("PADDLE_API_KEY");

const base = process.env.PADDLE_SANDBOX === "true" ? "https://sandbox-api.paddle.com" : "https://api.paddle.com";

async function paddle(path, body) {
  const response = await fetch(`${base}${path}`, {
    method: body ? "POST" : "GET",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) fail(`Paddle: ${path} → ${response.status} ${JSON.stringify(data).slice(0, 200)}`);
  return data;
}

/**
 * Every row of a list endpoint, following Paddle's cursor pages. Only the
 * path and query of `next` are used, so the key stays on this host.
 */
async function paddleList(path) {
  const rows = [];
  for (let next = path; next !== null;) {
    const page = await paddle(next);
    rows.push(...page.data);
    const url = page.meta?.pagination?.has_more === true ? page.meta.pagination.next : null;
    next = url ? `${new URL(url, base).pathname}${new URL(url, base).search}` : null;
  }
  return rows;
}

console.log(
  TRIAL_DAYS > 0
    ? `Recurring plans get a ${TRIAL_DAYS}-day trial variant (BILLING_TRIAL_DAYS).`
    : "No trial variants (BILLING_TRIAL_DAYS is 0 or unset).",
);

// Products: match by custom_data.kit_key so renames in the dashboard are safe.
const existingProducts = await paddleList("/products?per_page=200&status=active");
const productIds = new Map(
  existingProducts
    .filter((product) => typeof product.custom_data?.kit_key === "string")
    .map((product) => [product.custom_data.kit_key, product.id]),
);
for (const [key, entry] of Object.entries(PRODUCTS)) {
  if (productIds.has(key)) continue;
  const { data: product } = await paddle("/products", {
    name: entry.name,
    tax_category: "saas",
    custom_data: { kit_key: key },
  });
  productIds.set(key, product.id);
  console.log(`+ product ${key} → ${product.id}`);
}

// Prices: idempotent by lookup_key + trial-variant flag.
const existingPrices = await paddleList("/prices?per_page=200&status=active");
const priceKey = (customData) => `${customData?.lookup_key ?? ""}${customData?.trial === "true" ? "+trial" : ""}`;
const seen = new Set(
  existingPrices
    .filter((price) => typeof price.custom_data?.lookup_key === "string")
    .map((price) => priceKey(price.custom_data)),
);

let created = 0;
for (const plan of PLANS) {
  const variants = [
    { trial: false, custom_data: { lookup_key: plan.lookupKey, ...(plan.metadata ?? {}) } },
    ...(plan.interval !== null && TRIAL_DAYS > 0
      ? [{ trial: true, custom_data: { lookup_key: plan.lookupKey, trial: "true", ...(plan.metadata ?? {}) } }]
      : []),
  ];
  for (const variant of variants) {
    const key = priceKey(variant.custom_data);
    if (seen.has(key)) {
      console.log(`= ${key} exists`);
      continue;
    }
    await paddle("/prices", {
      product_id: productIds.get(plan.product),
      description: `${plan.lookupKey}${variant.trial ? " (trial)" : ""}`,
      unit_price: { amount: String(plan.amount), currency_code: CURRENCY.toUpperCase() },
      billing_cycle: plan.interval !== null ? { interval: plan.interval, frequency: 1 } : null,
      ...(variant.trial
        ? {
            trial_period: {
              interval: "day",
              frequency: TRIAL_DAYS,
              // Card-free trials, matching the kit's Stripe default.
              requires_payment_method: false,
            },
          }
        : {}),
      custom_data: variant.custom_data,
    });
    created += 1;
    console.log(`+ ${key}`);
  }
}

console.log(
  `✓ Paddle catalog ready (${created} created). Reminder: set your default payment link under Paddle > Checkout settings — transactions have no checkout.url without it.`,
);
