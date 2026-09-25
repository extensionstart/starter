import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { applyBillingModel, BILLING_MODELS, detectBillingModel, formatPlans } from "../lib/monetization.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../..");

const SITE_SRC = `export const siteConfig = {
  name: "ExtensionStart",
  pricing: {
    trialDays: 7,
    plans: [
      { lookupKey: "premium_monthly", name: "Monthly" },
      { lookupKey: "premium_yearly", name: "Annual" },
      { lookupKey: "premium_lifetime", name: "Lifetime" },
    ],
  },
} as const;
`;

test("every model has plans, a recipe, and unique lookup keys", () => {
  for (const [name, model] of Object.entries(BILLING_MODELS)) {
    assert.ok(model.plans.length > 0, `${name} has plans`);
    assert.ok(["freemium", "credits"].includes(model.recipe), `${name} recipe known`);
    const keys = model.plans.map((p) => p.lookupKey);
    assert.equal(new Set(keys).size, keys.length, `${name} keys unique`);
  }
  // Credit models default to the credits recipe (server-side balance wall).
  assert.equal(BILLING_MODELS["hybrid-credits"].recipe, "credits");
  assert.equal(BILLING_MODELS["credits-only"].recipe, "credits");
  assert.equal(BILLING_MODELS.subscription.recipe, "freemium");
});

test("applyBillingModel rewrites the plans array", () => {
  const { output, changed } = applyBillingModel(SITE_SRC, "hybrid-credits");
  assert.equal(changed, true);
  assert.deepEqual(
    [...output.matchAll(/lookupKey: "([^"]+)"/g)].map((m) => m[1]),
    ["premium_metered_monthly", "credits_pack_small", "credits_pack_large"],
  );
  assert.match(output, /name: "Credit Pack XL"/);
  // Amounts never land in the config: the picker renders the provider's.
  assert.doesNotMatch(output, /price:|cadence:|\$\d/);
  assert.doesNotMatch(output, /premium_yearly/);
  // Everything around the array is untouched.
  assert.match(output, /trialDays: 7/);
  assert.match(output, /name: "ExtensionStart"/);
  assert.match(output, /\} as const;/);
});

test("applyBillingModel is idempotent per model", () => {
  const first = applyBillingModel(SITE_SRC, "credits-only");
  const second = applyBillingModel(first.output, "credits-only");
  assert.equal(second.changed, false);
  assert.equal(second.output, first.output);
});

test("subscription model matches the checked-in default (no-op)", () => {
  const result = applyBillingModel(SITE_SRC, "subscription");
  assert.equal(result.changed, false);
});

test("lifetime-only keeps just the lifetime plan", () => {
  const { output } = applyBillingModel(SITE_SRC, "lifetime-only");
  assert.match(output, /premium_lifetime/);
  assert.doesNotMatch(output, /premium_monthly/);
});

test("detectBillingModel: by lookup keys, whatever the names and order; null for hand-made plans", () => {
  assert.equal(detectBillingModel(SITE_SRC), "subscription");
  for (const model of Object.keys(BILLING_MODELS)) {
    assert.equal(detectBillingModel(applyBillingModel(SITE_SRC, model).output), model);
  }
  const renamed = SITE_SRC.replace('"Monthly"', '"Pro monthly"').replace(
    '      { lookupKey: "premium_yearly", name: "Annual" },\n      { lookupKey: "premium_lifetime", name: "Lifetime" },',
    '      { lookupKey: "premium_lifetime", name: "Forever" },\n      { lookupKey: "premium_yearly", name: "Annual" },',
  );
  assert.equal(detectBillingModel(renamed), "subscription");
  assert.equal(detectBillingModel(SITE_SRC.replace("premium_yearly", "premium_quarterly")), null);
  assert.equal(detectBillingModel("export const x = 1;"), null);
});

test("unknown model and unrecognizable source throw", () => {
  assert.throws(() => applyBillingModel(SITE_SRC, "freemium"), /"freemium"/);
  assert.throws(() => applyBillingModel("export const x = 1;", "subscription"), /plans/);
});

test("formatPlans emits single-line entries at the given indent", () => {
  const out = formatPlans([{ lookupKey: "k", name: "N", note: "n" }], "  ");
  assert.equal(out.split("\n")[0], "  plans: [");
  assert.match(out, /^ {4}\{ lookupKey: "k", .* \},$/m);
  assert.match(out, /^ {2}\],$/m);
});

test("works against the real site.config.ts", async () => {
  const sitePath = join(ROOT, "apps/extension/site.config.ts");
  if (!existsSync(sitePath)) return; // pruned tree
  const source = readFileSync(sitePath, "utf8");
  // The config must match exactly one known model — the pristine template
  // matches "subscription", and a buyer repo the wizard already rewrote
  // matches whatever --billing-model produced (rewrites are idempotent).
  // Display copy drifting from lib/monetization.js shows up as zero matches.
  const matching = Object.keys(BILLING_MODELS).filter((model) => applyBillingModel(source, model).changed === false);
  assert.equal(
    matching.length,
    1,
    `site.config.ts matches exactly one billing model (got: ${matching.join(", ") || "none"})`,
  );
  // Rewriting to a different model still works and lands that model's plans.
  const target = matching[0] === "hybrid-credits" ? "subscription" : "hybrid-credits";
  const rewritten = applyBillingModel(source, target);
  assert.equal(rewritten.changed, true);
  for (const plan of BILLING_MODELS[target].plans) {
    assert.ok(rewritten.output.includes(plan.lookupKey), `${plan.lookupKey} in rewritten plans`);
  }
  // And the seed catalog (all three providers) covers every lookup key any
  // model sells. A clone that dropped billing has no catalog to check.
  const catalogPath = join(ROOT, "backend/payments/catalog.mjs");
  if (!existsSync(catalogPath)) return;
  const { PLANS } = await import(pathToFileURL(catalogPath).href);
  const seeded = new Set(PLANS.map((plan) => plan.lookupKey));
  for (const model of Object.values(BILLING_MODELS)) {
    for (const plan of model.plans) {
      assert.ok(seeded.has(plan.lookupKey), `${plan.lookupKey} seeded by backend/payments/catalog.mjs`);
    }
  }
});
