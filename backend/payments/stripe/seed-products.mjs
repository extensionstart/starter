/**
 * Seed the kit's catalog through the Stripe REST API (`pnpm seed:stripe`
 * from backend/functions, or `node backend/payments/stripe/seed-products.mjs`
 * from the repo root on the Supabase stack). No Stripe CLI required — the key
 * comes from the STRIPE_SECRET_KEY env var, or Firebase Secret Manager when
 * unset (set it once: `firebase functions:secrets:set STRIPE_SECRET_KEY`).
 *
 * Idempotent by lookup_key: an existing price is never re-priced (change
 * amounts freely in the dashboard; the backend resolves by lookup_key and
 * the extension shows what GET /billing/prices returns, so no display copy
 * needs updating). An archived PRODUCT behind an existing price is
 * reactivated, because checkout refuses it while the lookup key still
 * resolves. The catalog itself (lookup keys, default amounts, credit
 * metadata) is ../catalog.mjs, shared with the Polar and Paddle seeds.
 */
import process from "node:process";
import { CURRENCY, PLANS, PRODUCTS } from "../catalog.mjs";
import { fail, providerSecret } from "../deploy-env.mjs";

const secretKey = await providerSecret("STRIPE_SECRET_KEY");

async function stripe(path, params) {
  const response = await fetch(`https://api.stripe.com/v1/${path}`, {
    method: params ? "POST" : "GET",
    headers: {
      Authorization: `Basic ${Buffer.from(`${secretKey}:`).toString("base64")}`,
      ...(params ? { "Content-Type": "application/x-www-form-urlencoded" } : {}),
    },
    ...(params ? { body: params.toString() } : {}),
  });
  const data = await response.json();
  if (!response.ok) fail(`Stripe: ${data.error?.message ?? response.status}`);
  return data;
}

const keys = PLANS.map((plan) => plan.lookupKey);
const query = keys.map((k) => `lookup_keys[]=${k}`).join("&");
const existing = await stripe(`prices?expand[]=data.product&${query}`);
const present = new Set(existing.data.map((p) => p.lookup_key));

// Existing is not purchasable. An archived PRICE still holds its lookup key:
// in Stripe a changed amount is a new price, so this usually means the
// replacement never got the key — the buyer's call, not the seed's.
const stale = existing.data.filter((p) => !p.active).map((p) => p.lookup_key);
if (stale.length > 0) {
  fail(
    `${stale.join(", ")}: the price is archived. Move the lookup key to the replacement price (create it with transfer_lookup_key=true) or unarchive it in the dashboard, then rerun.`,
  );
}
// An archived PRODUCT behind a live price keeps the key resolving and fails
// only at checkout ("its product is not active"); the dashboard's Active
// filter just hides it. Reactivating is what the buyer wants from a seed.
const archivedProducts = new Map();
for (const price of existing.data) {
  const product = price.product;
  if (typeof product === "object" && product !== null && product.deleted !== true && product.active === false) {
    archivedProducts.set(product.id, product.name);
  }
}
for (const [id, name] of archivedProducts) {
  await stripe(`products/${id}`, new URLSearchParams({ active: "true" }));
  console.log(`↺ Product ${id} (${name}) was archived — reactivated so its prices can be bought again.`);
}

if (PLANS.every((plan) => present.has(plan.lookupKey))) {
  console.log(`✓ All ${keys.length} lookup keys already exist — nothing to do.`);
  process.exit(0);
}

for (const [productKey, product] of Object.entries(PRODUCTS)) {
  const missing = PLANS.filter((plan) => plan.product === productKey && !present.has(plan.lookupKey));
  if (missing.length === 0) continue;

  const stripeProduct = await stripe(
    "products",
    new URLSearchParams({ name: product.name, description: product.description }),
  );
  console.log(`✓ Product ${stripeProduct.id} (${product.name})`);

  for (const plan of missing) {
    const params = new URLSearchParams({
      product: stripeProduct.id,
      currency: CURRENCY,
      unit_amount: String(plan.amount),
      lookup_key: plan.lookupKey,
    });
    if (plan.interval) params.append("recurring[interval]", plan.interval);
    for (const [key, value] of Object.entries(plan.metadata ?? {})) {
      params.append(`metadata[${key}]`, value);
    }
    const created = await stripe("prices", params);
    console.log(`✓ ${created.lookup_key}: $${(created.unit_amount / 100).toFixed(2)} ${created.type}`);
  }
}
console.log("→ Prices live. Amounts are editable in the dashboard (lookup keys must stay).");
console.log("→ Credit amounts live in price metadata (credits / monthly_credits) — edit there.");
