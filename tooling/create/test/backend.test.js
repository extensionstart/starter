/**
 * Backend stack axis (B1): exactly one backend-* module ships. The wizard
 * enforces the choice; these tests cover the module-layer behavior it relies
 * on — stack modules resolve like any optional module, and a dropped stack's
 * backend/ file patterns DO delete (the feature-module backend skip does not
 * apply to backend-* ids).
 */
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildPlan, resolveBackend, resolveSelection } from "../lib/modules.js";

const MODULES = [
  { id: "auth", removable: false },
  {
    id: "backend-firebase",
    files: ["backend/functions/**", "apps/extension/utils/firebase.ts"],
    env: [{ name: "WXT_FIREBASE_HOSTING_URL" }],
    npmDependencies: { firebase: "^12.0.0" },
  },
  {
    id: "backend-supabase",
    files: ["backend/supabase/**", "apps/extension/utils/supabase.ts"],
    env: [{ name: "WXT_SUPABASE_URL" }, { name: "WXT_BACKEND" }],
    npmDependencies: { "@supabase/supabase-js": "^2.48.0" },
  },
  { id: "billing", files: ["backend/functions/src/billing/**"] },
];

test("resolveSelection: keeping one stack drops the other", () => {
  const { keep, drop } = resolveSelection(MODULES, ["backend-firebase", "billing"]);
  assert.ok(keep.includes("backend-firebase"));
  assert.ok(drop.includes("backend-supabase"));

  const supa = resolveSelection(MODULES, ["backend-supabase", "billing"]);
  assert.ok(supa.keep.includes("backend-supabase"));
  assert.ok(supa.drop.includes("backend-firebase"));
});

test("buildPlan: a dropped stack module deletes its backend/ tree; a feature module does not", () => {
  const root = mkdtempSync(join(tmpdir(), "extstart-backend-"));
  try {
    mkdirSync(join(root, "backend/supabase/functions"), { recursive: true });
    mkdirSync(join(root, "backend/functions/src/billing"), { recursive: true });
    mkdirSync(join(root, "apps/extension/utils"), { recursive: true });
    writeFileSync(join(root, "backend/supabase/functions/index.ts"), "");
    writeFileSync(join(root, "backend/functions/src/billing/types.ts"), "");
    writeFileSync(join(root, "apps/extension/utils/supabase.ts"), "");
    writeFileSync(join(root, "apps/extension/utils/firebase.ts"), "");

    // Firebase chosen: backend-supabase + (say) billing dropped.
    const plan = buildPlan(root, MODULES, ["backend-supabase", "billing"]);
    const deleted = plan.deletions.map((d) => d.path);
    assert.ok(deleted.includes(join(root, "backend/supabase")), "stack backend tree deletes");
    assert.ok(deleted.includes(join(root, "apps/extension/utils/supabase.ts")));
    // billing's backend/functions pattern still only warns (self-contained deploy)
    assert.ok(plan.backendSkipped.includes("backend/functions/src/billing/**"));
    assert.ok(!deleted.some((p) => p.includes(join("backend", "functions"))));

    // Supabase chosen: firebase stack files delete, its dep is removable.
    const supaPlan = buildPlan(root, MODULES, ["backend-firebase"]);
    const supaDeleted = supaPlan.deletions.map((d) => d.path);
    assert.ok(supaDeleted.includes(join(root, "apps/extension/utils/firebase.ts")));
    assert.ok(supaPlan.depRemovals.includes("firebase"));
    // A feature dropped with the stack: its backend files go with the stack, so none "stay".
    const both = buildPlan(root, MODULES, ["backend-firebase", "billing"]);
    assert.ok(both.deletions.some((d) => d.path === join(root, "backend/functions")));
    assert.deepEqual(both.backendSkipped, []);
    // WXT_BACKEND survives a firebase-chosen prune only via the kept stack:
    const fbPlan = buildPlan(root, MODULES, ["backend-supabase", "billing"]);
    assert.ok(fbPlan.envRemovals.includes("WXT_SUPABASE_URL"));
    assert.ok(fbPlan.envRemovals.includes("WXT_BACKEND"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("resolveBackend: a configured clone defaults to the stack it ships; a pruned stack is refused", () => {
  const both = ["backend-firebase", "backend-supabase"];
  assert.equal(resolveBackend(null, both), "firebase", "the fresh kit defaults to firebase");
  assert.equal(resolveBackend("supabase", both), "supabase");
  // A Supabase clone re-running the wizard must not plan to delete its only backend.
  assert.equal(resolveBackend(null, ["backend-supabase"]), "supabase");
  assert.equal(resolveBackend(null, ["backend-firebase"]), "firebase");
  assert.equal(resolveBackend("supabase", ["backend-supabase"]), "supabase");
  assert.throws(() => resolveBackend("supabase", ["backend-firebase"]), /--backend supabase/);
  assert.throws(() => resolveBackend("firebase", ["backend-supabase"]), /--backend firebase/);
});
