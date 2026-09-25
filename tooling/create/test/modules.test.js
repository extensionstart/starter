import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildPlan, discoverModules, markersIntact, planEnvAndPermissions, resolveSelection } from "../lib/modules.js";

const MODULES = [
  { id: "auth", removable: false, env: [{ name: "WXT_CLIENT_ID" }], permissions: ["identity"] },
  { id: "core-ext", removable: false, permissions: ["storage"] },
  {
    id: "billing",
    dependsOn: ["auth"],
    env: [{ name: "WXT_API_URL" }, { name: "WXT_PREMIUM" }],
  },
  { id: "paywall", dependsOn: ["auth", "billing"], env: [{ name: "WXT_API_URL" }], permissions: ["alarms"] },
  { id: "uninstall-feedback", env: [{ name: "WXT_API_URL" }], permissions: ["alarms"] },
  { id: "broadcasts" },
  { id: "sales", internal: true },
];

test("resolveSelection: core modules always kept, rest dropped by default", () => {
  const { keep, drop } = resolveSelection(MODULES, []);
  assert.deepEqual(keep.sort(), ["auth", "core-ext"]);
  assert.deepEqual(drop.sort(), ["billing", "broadcasts", "paywall", "sales", "uninstall-feedback"]);
});

test("resolveSelection: internal modules are always pruned and refuse --keep", () => {
  const { drop } = resolveSelection(MODULES, ["billing"]);
  assert.ok(drop.includes("sales"));
  assert.throws(() => resolveSelection(MODULES, ["sales"]), /seller-internal/);
});

test("resolveSelection: keeping paywall force-keeps billing (transitive deps)", () => {
  const { keep, forcedKeeps } = resolveSelection(MODULES, ["paywall"]);
  assert.ok(keep.includes("billing"));
  assert.ok(forcedKeeps.some((f) => f.startsWith("billing")));
});

test("resolveSelection: dropping billing therefore drops paywall", () => {
  const { drop } = resolveSelection(MODULES, ["broadcasts", "uninstall-feedback"]);
  assert.ok(drop.includes("billing"));
  assert.ok(drop.includes("paywall"));
});

test("resolveSelection: unknown id is an error", () => {
  assert.throws(() => resolveSelection(MODULES, ["nope"]), /\bnope\b/);
});

test("buildPlan: internal whole-directory module (apps/web-style `dir/**`) plans a recursive dir delete", () => {
  // Fixture repo: a whole app directory owned by an internal module — the
  // apps/web, apps/docs, and tooling/sales shape.
  const root = mkdtempSync(join(tmpdir(), "es-modules-test-"));
  try {
    mkdirSync(join(root, "apps/web/src"), { recursive: true });
    writeFileSync(join(root, "apps/web/module.json"), "{}");
    writeFileSync(join(root, "apps/web/src/config.ts"), "export const x = 1;\n");

    const modules = [
      { id: "core-ext", removable: false, files: ["packages/core-ext/**"] },
      { id: "web", internal: true, files: ["apps/web/**"] },
    ];

    // Internal modules are always in the drop set, even with no --keep.
    const { drop } = resolveSelection(modules, []);
    assert.ok(drop.includes("web"));

    const plan = buildPlan(root, modules, drop);
    const webDeletion = plan.deletions.find((d) => d.path === join(root, "apps/web"));
    assert.ok(webDeletion, "expected a deletion entry for the whole apps/web directory");
    assert.equal(webDeletion.isDir, true, "a `dir/**` pattern must plan a recursive directory delete");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("planEnvAndPermissions: shared env/permission survives while any owner is kept", () => {
  // billing+paywall dropped, uninstall-feedback kept → WXT_API_URL and alarms stay.
  let plan = planEnvAndPermissions(MODULES, new Set(["billing", "paywall"]));
  assert.deepEqual(plan.envRemovals, ["WXT_PREMIUM"]);
  assert.deepEqual(plan.permissionRemovals, []);

  // all three owners dropped → both removable.
  plan = planEnvAndPermissions(MODULES, new Set(["billing", "paywall", "uninstall-feedback"]));
  assert.deepEqual(plan.envRemovals.sort(), ["WXT_API_URL", "WXT_PREMIUM"]);
  assert.deepEqual(plan.permissionRemovals, ["alarms"]);
});

test("discoverModules: a nested checkout (stray clone, worktree) is not part of the clone", () => {
  const root = mkdtempSync(join(tmpdir(), "extstart-discover-"));
  const put = (path, content) => {
    mkdirSync(join(root, path, ".."), { recursive: true });
    writeFileSync(join(root, path), content);
  };
  try {
    put("apps/extension/module.json", JSON.stringify({ id: "paywall" }));
    // A clone of the kit inside the clone: its own .git directory.
    put("my-extension/.git/HEAD", "ref: refs/heads/main\n");
    put("my-extension/apps/extension/module.json", JSON.stringify({ id: "paywall" }));
    // A worktree or submodule: .git is a file.
    put("worktree/.git", "gitdir: ../.git/worktrees/w\n");
    put("worktree/module.json", JSON.stringify({ id: "billing" }));
    const found = discoverModules(root);
    assert.deepEqual(
      found.map((m) => [m.id, m.manifestPath.slice(root.length + 1)]),
      [["paywall", "apps/extension/module.json"]],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("markersIntact: every existing wiring file still carries the module's marker", () => {
  const root = mkdtempSync(join(tmpdir(), "es-markers-"));
  try {
    mkdirSync(join(root, "src"), { recursive: true });
    writeFileSync(join(root, "src/index.ts"), "import './a'; // module:alpha\nimport './b';\n");
    writeFileSync(join(root, "src/other.ts"), "// module:alpha:start\nx();\n// module:alpha:end\n");
    writeFileSync(join(root, "src/stripped.ts"), "import './b';\n");
    assert.equal(markersIntact(root, { id: "alpha", wiring: ["src/index.ts", "src/other.ts"] }), true);
    assert.equal(
      markersIntact(root, { id: "alpha", wiring: ["src/index.ts", "src/stripped.ts"] }),
      false,
      "one stripped file is enough to lock it",
    );
    assert.equal(markersIntact(root, { id: "beta", wiring: ["src/index.ts"] }), false);
    assert.equal(markersIntact(root, { id: "alpha-x", wiring: ["src/index.ts"] }), false, "ids are boundary-checked");
    assert.equal(markersIntact(root, { id: "gamma" }), true, "no wiring: nothing to strip");
    assert.equal(
      markersIntact(root, { id: "alpha", wiring: ["src/gone.ts"] }),
      true,
      "a wiring file already gone has nothing to strip",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("resolveSelection: a module that needs an excluded stack is dropped with it, transitively, instead of pulling it back", () => {
  const modules = [
    { id: "auth", removable: false },
    { id: "backend-firebase" },
    { id: "backend-supabase" },
    { id: "uninstall-feedback", dependsOn: ["backend-firebase"] },
    { id: "survey-report", dependsOn: ["uninstall-feedback"] },
    { id: "broadcasts" },
  ];
  const keepIds = ["uninstall-feedback", "survey-report", "broadcasts", "backend-supabase"];
  const { keep, drop, forcedKeeps, forcedDrops } = resolveSelection(modules, keepIds, {
    exclude: ["backend-firebase"],
  });
  assert.deepEqual(keep.sort(), ["auth", "backend-supabase", "broadcasts"]);
  assert.deepEqual(drop.sort(), ["backend-firebase", "survey-report", "uninstall-feedback"]);
  assert.deepEqual(forcedKeeps, [], "the excluded stack is never forced back in");
  assert.deepEqual(forcedDrops, [
    "uninstall-feedback (needs backend-firebase)",
    "survey-report (needs uninstall-feedback)",
  ]);

  // A clone that already pruned the stack: the excluded id is not in the tree.
  const clone = modules.filter((m) => m.id !== "backend-firebase");
  assert.deepEqual(resolveSelection(clone, keepIds, { exclude: ["backend-firebase"] }).forcedDrops.length, 2);

  // A pinned module (no markers left to prune it with) stays; its stack still does not come back.
  const pinned = resolveSelection(modules, keepIds, { exclude: ["backend-firebase"], pinned: ["uninstall-feedback"] });
  assert.ok(pinned.keep.includes("uninstall-feedback"));
  assert.ok(pinned.drop.includes("backend-firebase"));
});
