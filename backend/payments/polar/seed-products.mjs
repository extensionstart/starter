/**
 * Seed the kit's pricing models on Polar (`pnpm seed:polar`).
 * The token comes from the POLAR_ACCESS_TOKEN env var, or Firebase Secret
 * Manager when unset (`firebase functions:secrets:set POLAR_ACCESS_TOKEN`).
 * POLAR_SANDBOX=true targets the sandbox org (separate account and token).
 * It and BILLING_TRIAL_DAYS follow the deploy's settings: the environment,
 * else backend/functions/.env on the Firebase stack (../deploy-env.mjs).
 *
 * The catalog is ../catalog.mjs (shared with the Stripe and Paddle seeds),
 * adapted to Polar's model:
 *   - one product = one billing cadence, so monthly/yearly/lifetime are
 *     separate PRODUCTS; the kit's lookup key lives in product metadata.
 *   - credit amounts (`credits` / `monthly_credits`) live in product
 *     metadata — the backend copies them into checkout metadata, never
 *     trusting client input.
 *   - trials are product config (`trial_interval`), BILLING_TRIAL_DAYS
 *     days on the recurring plans and none when it is 0 or unset (it must
 *     match a `trial: { days, card: true }` in paywall.config.ts); the
 *     backend suppresses them per checkout (`allow_trial: false`) while
 *     BILLING_TRIAL_DAYS is 0 and for trial-ineligible users.
 *
 * Idempotent by metadata lookup_key: existing products are never touched
 * (change amounts freely in the dashboard; the backend resolves by
 * lookup_key and the picker shows the amount Polar returns).
 */
import process from "node:process";
import { PLANS } from "../catalog.mjs";
import { fail, loadDeployEnv, providerSecret, trialDays } from "../deploy-env.mjs";

loadDeployEnv();
const TRIAL_DAYS = trialDays();
const accessToken = await providerSecret("POLAR_ACCESS_TOKEN");

const base = process.env.POLAR_SANDBOX === "true" ? "https://sandbox-api.polar.sh/v1" : "https://api.polar.sh/v1";

async function polar(path, body) {
  const response = await fetch(`${base}${path}`, {
    method: body ? "POST" : "GET",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Polar-Version": "2026-10",
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) fail(`Polar: ${path} → ${response.status} ${JSON.stringify(data).slice(0, 200)}`);
  return data;
}

console.log(
  TRIAL_DAYS > 0
    ? `Recurring plans get a ${TRIAL_DAYS}-day trial (BILLING_TRIAL_DAYS).`
    : "No trial on any plan (BILLING_TRIAL_DAYS is 0 or unset).",
);

/** Every non-archived product, page by page: Polar caps a page at 100. */
async function allProducts() {
  const products = [];
  for (let page = 1; ; page += 1) {
    const { items, pagination } = await polar(`/products/?is_archived=false&limit=100&page=${page}`);
    products.push(...items);
    if (items.length === 0 || page >= (pagination?.max_page ?? 1)) return products;
  }
}

const existing = await allProducts();
const byKey = new Map(
  existing
    .filter((product) => typeof product.metadata?.lookup_key === "string")
    .map((product) => [product.metadata.lookup_key, product]),
);

let created = 0;
for (const plan of PLANS) {
  if (byKey.has(plan.lookupKey)) {
    console.log(`= ${plan.lookupKey} exists (${byKey.get(plan.lookupKey).id})`);
    continue;
  }
  const product = await polar("/products/", {
    name: plan.name,
    recurring_interval: plan.interval,
    ...(plan.interval !== null && TRIAL_DAYS > 0 ? { trial_interval: "day", trial_interval_count: TRIAL_DAYS } : {}),
    prices: [{ amount_type: "fixed", price_amount: plan.amount }],
    metadata: { lookup_key: plan.lookupKey, ...(plan.metadata ?? {}) },
  });
  created += 1;
  console.log(`+ ${plan.lookupKey} → ${product.id}`);
}

console.log(`✓ Polar catalog ready (${created} created, ${PLANS.length - created} existing)`);
