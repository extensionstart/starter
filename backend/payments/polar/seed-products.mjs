/**
 * Seeds the catalog (../catalog.mjs) on Polar. The wizard's payments step
 * runs it; by hand, `node backend/payments/polar/seed-products.mjs`. The
 * token comes from POLAR_ACCESS_TOKEN, else the stack's secret store, and
 * POLAR_SANDBOX=true targets the sandbox (a separate account and token).
 * Both follow the deploy's settings (../deploy-env.mjs).
 *
 * In Polar each billing cadence is its own product, so every plan becomes a
 * product with the lookup key and credit amounts in its metadata. The
 * recurring ones get a BILLING_TRIAL_DAYS trial (none at 0), which must
 * match a `trial: { days, card: true }` in paywall.config.ts. Checkout
 * withholds it while BILLING_TRIAL_DAYS is 0, and from accounts that
 * already had a trial.
 *
 * Idempotent by the metadata lookup_key: an existing product is never
 * touched, so change amounts in the dashboard as you like.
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
      "Polar-Version": "2026-10", // the backend's API_VERSION (billing/polar.ts)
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
