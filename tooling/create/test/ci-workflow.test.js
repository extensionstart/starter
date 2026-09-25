/**
 * The CI workflow ships to buyers, so it has to survive the prune of either
 * backend stack: once the wizard drops a stack, no step may reference that
 * stack's files, the seller's own prune check is gone, and no marker
 * residue may remain (the seller repo's own steps: ci-workflow-seller.test.js). Runs the wizard's own
 * transforms (wiring strip, then the residue cleanup) on the real
 * .github/workflows/ci.yml with the real module manifests.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildPlan, discoverModules } from "../lib/modules.js";
import { stripAllMarkers, stripMarkers } from "../lib/prune.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const CI = ".github/workflows/ci.yml";

// Until the wizard runs, both stacks (and their markers) are here to prune.
const UNPRUNED = existsSync(join(ROOT, "backend/functions")) && existsSync(join(ROOT, "backend/supabase"));

/** What CI references of each stack: gone once that stack is dropped. */
const STACK_REFS = {
  "backend-firebase": [
    /backend\/functions/,
    /backend\/firebase-hosting/,
    /@extensionstart\/functions/,
    /sync-core\.mjs/, // compares against backend/functions sources
    /WXT_BACKEND=supabase/, // the second-stack build needs both stacks
  ],
  "backend-supabase": [/backend\/supabase/, /deno check/, /--backend supabase/, /WXT_BACKEND=supabase/],
};

/** The CI a buyer gets after the wizard drops `stack` (and, as always, the seller-internal modules). */
function pruneCi(stack) {
  const modules = discoverModules(ROOT);
  const dropped = [stack, ...modules.filter((m) => m.internal === true).map((m) => m.id)];
  const plan = buildPlan(ROOT, modules, dropped);
  assert.ok(plan.wiringFiles.includes(join(ROOT, CI)), `${stack} lists ${CI} as wiring, or the pruner never opens it`);
  const stripped = stripMarkers(readFileSync(join(ROOT, CI), "utf8"), dropped, CI).output;
  return stripAllMarkers(stripped, { hashComments: true }).output;
}

/** Job ids: the two-space keys under `jobs:`. */
const jobsOf = (yml) => [...yml.slice(yml.search(/^jobs:$/m)).matchAll(/^ {2}([\w-]+):$/gm)].map((m) => m[1]);

for (const [dropped, kept, jobs] of [
  ["backend-supabase", "backend-firebase", ["checks", "e2e", "rules", "build"]],
  ["backend-firebase", "backend-supabase", ["checks", "e2e", "deno-check", "build"]],
]) {
  test(`ci.yml after dropping ${dropped}: no step references it, ${kept}'s steps stay`, { skip: !UNPRUNED }, () => {
    const ci = pruneCi(dropped);
    const lines = ci.split("\n");
    for (const ref of STACK_REFS[dropped]) {
      const hit = lines.find((line) => ref.test(line));
      assert.equal(hit, undefined, `still references ${ref}: ${hit?.trim()}`);
    }
    assert.ok(!ci.includes("module:"), "no marker residue");
    assert.deepEqual(jobsOf(ci), jobs);
    // The kept stack's own checks survive the prune.
    assert.match(
      ci,
      kept === "backend-firebase"
        ? /Cloud Build install parity/
        : /deno check backend\/supabase\/functions\/api\/index\.ts/,
    );
    // Stack-neutral CI is untouched; the seller's prune check is gone.
    assert.match(ci, /pnpm --filter @extensionstart\/extension e2e/);
    assert.match(ci, /index\.js --yes --dry-run --skip-verify --force$/m);
    assert.doesNotMatch(ci, /git archive HEAD/);
  });
}
