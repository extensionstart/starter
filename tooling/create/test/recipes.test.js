import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { applyPaidDisclosure, applyRecipe, detectRecipe, RECIPES } from "../lib/recipes.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../..");

const CONFIG_SRC = `
export const paywallConfig = {
  features: {
    // The demo card in the popup and side panel (components/YourFeature.tsx)
    // and the on-page status card both call these two.
    "your-free-action": { free: 10, per: "ever" }, // 10 free uses, then the wall
    "premium-demo": "pro", // Pro only: the wall appears on click
  },
  trial: false,
  prompt: false,
} satisfies PaywallConfig;
`;

test("detectRecipe: the shipped config is freemium", () => {
  assert.equal(detectRecipe(CONFIG_SRC), "freemium");
});

test("applyRecipe: free-trial swaps the trial line and says the allowance starts after the trial", () => {
  const { output, changed, previous } = applyRecipe(CONFIG_SRC, "free-trial");
  assert.equal(changed, true);
  assert.equal(previous, "freemium");
  assert.match(output, /^ {2}trial: \{ days: 14, notice: 3 \},$/m);
  assert.match(output, /^ {2}prompt: false,$/m);
  assert.match(
    output,
    /^ {4}"your-free-action": \{ free: 10, per: "ever" \}, \/\/ 10 free uses after the trial, then the wall$/m,
  );
  assert.doesNotMatch(output, /paidOnly/);
  assert.equal(detectRecipe(output), "free-trial");
});

test("applyRecipe: paid-only adds paidOnly after prompt, locks both demo features, and freemium undoes it", () => {
  const paid = applyRecipe(CONFIG_SRC, "paid-only").output;
  assert.match(paid, /^ {2}prompt: "first-run",\n {2}paidOnly: true, \/\/ no free plan/m);
  assert.match(paid, /^ {2}trial: \{ days: 7, card: true \},$/m);
  assert.match(paid, /^ {4}"your-free-action": "pro", \/\/ Pro only: there is no free plan$/m);
  assert.equal(detectRecipe(paid), "paid-only");
  const back = applyRecipe(paid, "freemium").output;
  assert.doesNotMatch(back, /paidOnly/);
  assert.equal(back, CONFIG_SRC);
});

test("applyRecipe: daily-limit turns the core action into a per-day allowance, comment included", () => {
  const { output } = applyRecipe(CONFIG_SRC, "daily-limit");
  assert.match(
    output,
    /^ {4}"your-free-action": \{ free: 5, per: "day" \}, \/\/ 5 free uses a day, then the wall until midnight$/m,
  );
  assert.match(output, /^ {4}"premium-demo": "pro", \/\/ Pro only: the wall appears on click$/m);
  assert.doesNotMatch(output, /10 free uses/);
  assert.equal(detectRecipe(output), "daily-limit");
});

test("applyRecipe: credits keeps the core action free and makes the extra a credit feature", () => {
  const { output } = applyRecipe(CONFIG_SRC, "credits");
  assert.match(output, /^ {4}"your-free-action": "free", \/\/ free on every plan$/m);
  assert.match(output, /^ {4}"premium-demo": \{ credits: 1 \}, \/\/ 1 credit per use, consumed on the server$/m);
  assert.equal(detectRecipe(output), "credits");
});

test("applyRecipe: manual is core free, extras locked, no prompt", () => {
  const { output } = applyRecipe(CONFIG_SRC, "manual");
  assert.match(output, /^ {4}"your-free-action": "free", \/\/ free on every plan$/m);
  assert.match(output, /^ {2}prompt: false,$/m);
  assert.equal(detectRecipe(output), "manual");
});

test("applyRecipe: other lines and their comments are untouched", () => {
  const { output } = applyRecipe(CONFIG_SRC, "daily-limit");
  assert.match(output, /^ {4}\/\/ and the on-page status card both call these two\.$/m);
  assert.match(output, /^\} satisfies PaywallConfig;$/m);
});

test("applyRecipe: renamed demo features are reported and keep their values; trial and prompt still switch", () => {
  assert.deepEqual(applyRecipe(CONFIG_SRC, "daily-limit").missing, []);
  const renamed = CONFIG_SRC.replace('"your-free-action"', '"summarize"').replace('"premium-demo"', '"export-pdf"');
  const { output, missing } = applyRecipe(renamed, "free-trial");
  assert.deepEqual(missing, ["your-free-action", "premium-demo"]);
  assert.match(output, /^ {2}trial: \{ days: 14, notice: 3 \},$/m);
  assert.match(output, /^ {4}"summarize": \{ free: 10, per: "ever" \}, \/\/ 10 free uses, then the wall$/m);
  assert.match(output, /^ {4}"export-pdf": "pro", \/\/ Pro only: the wall appears on click$/m);
  const oneGone = CONFIG_SRC.replace('"premium-demo"', '"export-pdf"');
  assert.deepEqual(applyRecipe(oneGone, "credits").missing, ["premium-demo"]);
});

test("applyRecipe: choosing the current recipe is a no-op", () => {
  const result = applyRecipe(CONFIG_SRC, "freemium");
  assert.equal(result.changed, false);
  assert.equal(result.output, CONFIG_SRC);
});

test("applyRecipe: unknown recipe throws with the available list", () => {
  assert.throws(() => applyRecipe(CONFIG_SRC, "bogus"), /freemium/);
});

test("applyPaidDisclosure: sets and clears the listing sentence", () => {
  const site = 'export const siteConfig = {\n  store: {\n    paidDisclosure: "",\n  },\n};\n';
  const set = applyPaidDisclosure(site, "Requires a subscription.");
  assert.match(set.output, /paidDisclosure: "Requires a subscription\.",/);
  assert.equal(applyPaidDisclosure(set.output, "").output, site);
});

const REAL_CONFIG = join(ROOT, "apps/extension/paywall.config.ts");
const REAL_SITE = join(ROOT, "apps/extension/site.config.ts");

// Skipped on pruned trees where the paywall module is gone.
test(
  "every recipe applies to the real paywall.config.ts and round-trips through detectRecipe",
  { skip: !existsSync(REAL_CONFIG) },
  () => {
    const real = readFileSync(REAL_CONFIG, "utf8");
    assert.equal(detectRecipe(real), "freemium");
    assert.equal(applyRecipe(real, "freemium").changed, false, "the shipped comments match the freemium recipe's");
    for (const name of Object.keys(RECIPES)) {
      const { output } = applyRecipe(real, name);
      assert.equal(detectRecipe(output), name, `round-trip failed for ${name}`);
    }
  },
);

test("the real site.config.ts carries the paidDisclosure slot", { skip: !existsSync(REAL_SITE) }, () => {
  assert.doesNotThrow(() => applyPaidDisclosure(readFileSync(REAL_SITE, "utf8"), ""));
});
