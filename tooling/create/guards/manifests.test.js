/**
 * Guard: every real module.json in the repo stays internally consistent —
 * files/wiring paths resolve, env names exist in the extension env template,
 * and no field smuggles a URL where the pruner expects a path. Runs against
 * the actual repo tree, so drift fails the suite the moment it lands, in the
 * kit and in a buyer's configured clone alike; only the checks that need
 * every module's files and markers skip once the wizard has pruned.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, dirname, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { globSync } from "node:fs";
import { discoverModules, planEnvAndPermissions, walkable } from "../lib/modules.js";
import { parseEnvLine } from "../lib/env-file.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../..");

const present = (id) => discoverModules(ROOT).some((m) => m.id === id);
// The wizard always drops one backend stack. After that, a kept manifest can
// name files a dropped module took along, and the markers are stripped.
const PRUNED = !(present("backend-firebase") && present("backend-supabase"))
  ? "the wizard pruned this clone: kept manifests may name files that are gone"
  : false;

function resolves(pattern) {
  if (pattern.includes("*")) return globSync(pattern, { cwd: ROOT }).length > 0;
  return existsSync(join(ROOT, pattern));
}

test("every module.json files/wiring path resolves", { skip: PRUNED }, () => {
  const modules = discoverModules(ROOT);
  assert.ok(modules.length >= 10, `expected the full manifest set, found ${modules.length}`);
  const missing = [];
  for (const m of modules) {
    for (const pattern of [...(m.files ?? []), ...(m.wiring ?? [])]) {
      if (!resolves(pattern)) missing.push(`${m.id}: ${pattern}`);
    }
  }
  assert.deepEqual(missing, []);
});

test("no manifest field holds a URL where the pruner expects a path", () => {
  const offenders = [];
  for (const m of discoverModules(ROOT)) {
    for (const pattern of [...(m.files ?? []), ...(m.wiring ?? [])]) {
      if (/^[a-z]+:\/\//.test(pattern)) offenders.push(`${m.id}: ${pattern}`);
    }
  }
  assert.deepEqual(offenders, []);
});

test("every module env var appears in the extension env template", () => {
  const template = readFileSync(join(ROOT, "apps/extension/.env.example"), "utf8");
  const missing = [];
  for (const m of discoverModules(ROOT)) {
    for (const entry of m.env ?? []) {
      // Backend-only vars (secrets, BILLING_*) live in backend templates.
      if (!entry.name.startsWith("WXT_")) continue;
      if (!template.includes(entry.name)) missing.push(`${m.id}: ${entry.name}`);
    }
  }
  assert.deepEqual(missing, []);
});

/** True when `file` (repo-relative) is one of the module's own files. */
const owns = (m, file) =>
  (m.files ?? []).some((p) => (p.endsWith("/**") ? file.startsWith(p.slice(0, -2)) : file === p));

/**
 * Every `module:<id>` marker comment in the buyer-facing trees the pruner
 * edits, as [id, repo-relative file]. Files of seller-internal modules are
 * skipped: they never reach a buyer, and the seller docs quote the grammar.
 */
function markers(modules) {
  const internal = modules.filter((m) => m.internal === true);
  /** @type {Array<[string, string]>} */
  const found = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      const rel = relative(ROOT, path).split("\\").join("/");
      if (internal.some((m) => owns(m, rel))) continue;
      if (entry.isDirectory()) {
        if (walkable(path)) walk(path);
        continue;
      }
      if (!/\.(tsx?|jsx?|mjs|cjs|css|html|astro|ya?ml|md)$/.test(entry.name)) continue;
      scan(path, rel);
    }
  };
  const scan = (path, rel) => {
    const source = readFileSync(path, "utf8");
    for (const match of source.matchAll(/(?:\/\/|\/\*|<!--|(?:^|\s)#)\s*module:([a-z][a-z0-9-]*)/gm))
      found.push([match[1], rel]);
  };
  for (const top of ["apps", "packages", "backend", ".github/workflows", ".claude/commands"])
    if (existsSync(join(ROOT, top))) walk(join(ROOT, top));
  // Root files the pruner edits: the agent instructions, the README, the ignore and workspace files.
  for (const file of [".gitignore", ".prettierignore", "pnpm-workspace.yaml", "README.md", "AGENTS.md"])
    if (existsSync(join(ROOT, file))) scan(join(ROOT, file), file);
  return found;
}

test(
  "markers and wiring agree: every marker sits in its module's wiring (or own files), every wiring file carries one",
  { skip: PRUNED },
  () => {
    const modules = discoverModules(ROOT);
    const byId = new Map(modules.map((m) => [m.id, m]));
    const found = markers(modules);
    const problems = [];
    for (const [id, file] of found) {
      const m = byId.get(id);
      if (!m) problems.push(`${file}: module:${id} names no module`);
      // A marker in a module's own file only labels it: the file goes with the module.
      else if (!(m.wiring ?? []).includes(file) && !owns(m, file))
        problems.push(`${file} carries module:${id}, but ${id} does not list it as wiring (the pruner never opens it)`);
    }
    for (const m of modules) {
      for (const file of m.wiring ?? []) {
        if (!found.some(([id, f]) => id === m.id && f === file))
          problems.push(`${m.id} lists ${file} as wiring, but it carries no module:${m.id} marker`);
      }
    }
    assert.deepEqual(problems, []);
  },
);

/**
 * The permission strings of wxt.config.ts's `permissions:` (or
 * `host_permissions:`) value: every quoted string inside its array
 * literals, whichever browser branch they sit on.
 */
function manifestPermissions(key) {
  const source = readFileSync(join(ROOT, "apps/extension/wxt.config.ts"), "utf8");
  const value = new RegExp(`\\b${key}:\\s*([\\s\\S]*?\\])\\s*,\\s*\\n`).exec(source)?.[1] ?? "";
  const arrays = [...value.matchAll(/\[([^\]]*)\]/g)].map((m) => m[1]);
  return new Set(arrays.flatMap((array) => [...array.matchAll(/['"]([^'"]+)['"]/g)].map((m) => m[1])));
}

test("wxt.config.ts requests exactly the permissions the modules declare", () => {
  const modules = discoverModules(ROOT);
  for (const [key, field] of [
    ["permissions", "permissions"],
    ["host_permissions", "hostPermissions"],
  ]) {
    const requested = manifestPermissions(key);
    const declared = new Set(modules.flatMap((m) => m[field] ?? []));
    assert.deepEqual(
      [...requested].filter((p) => !declared.has(p)),
      [],
      `${key} no module owns: the pruner can never remove it`,
    );
    assert.deepEqual(
      [...declared].filter((p) => !requested.has(p)),
      [],
      `module ${field} wxt.config.ts does not request`,
    );
  }
  assert.ok(manifestPermissions("permissions").has("storage"), "the parser finds the arrays");
});

test(
  "a permission two kept modules need survives pruning one of them (webNavigation: billing and backend-firebase)",
  { skip: !(present("billing") && present("backend-firebase")) && "billing or backend-firebase is pruned" },
  () => {
    const modules = discoverModules(ROOT);
    const owners = modules
      .filter((m) => (m.permissions ?? []).includes("webNavigation"))
      .map((m) => m.id)
      .sort();
    assert.deepEqual(owners, ["backend-firebase", "billing"]);
    assert.ok(!planEnvAndPermissions(modules, new Set(["billing"])).permissionRemovals.includes("webNavigation"));
    assert.ok(
      !planEnvAndPermissions(modules, new Set(["backend-firebase"])).permissionRemovals.includes("webNavigation"),
    );
    assert.ok(
      planEnvAndPermissions(modules, new Set(["billing", "backend-firebase"])).permissionRemovals.includes(
        "webNavigation",
      ),
    );
  },
);

test("every WXT_ variable in the extension env template, commented-out slots included, belongs to a module", () => {
  const template = readFileSync(join(ROOT, "apps/extension/.env.example"), "utf8");
  const owned = new Set(discoverModules(ROOT).flatMap((m) => (m.env ?? []).map((e) => e.name)));
  const names = template
    .split("\n")
    .map((line) => parseEnvLine(line)?.name)
    .filter((name) => name !== undefined && name.startsWith("WXT_"));
  assert.ok(names.length > 5, "the template parses");
  assert.deepEqual(
    names.filter((name) => !owned.has(name)),
    [],
    "the env pruner can never remove these",
  );
});

test("manifest paths are exact files or a trailing dir/** (the only patterns the pruner expands)", () => {
  const offenders = [];
  for (const m of discoverModules(ROOT)) {
    for (const pattern of m.files ?? [])
      if (pattern.slice(0, pattern.endsWith("/**") ? -3 : undefined).includes("*"))
        offenders.push(`${m.id} files: ${pattern}`);
    for (const file of m.wiring ?? []) if (file.includes("*")) offenders.push(`${m.id} wiring: ${file}`);
  }
  assert.deepEqual(offenders, []);
});

/**
 * The subset of JSON Schema module.schema.json uses: type, required,
 * properties, additionalProperties, items, pattern. Returns the problems.
 */
function validate(value, schema, path = "") {
  const problems = [];
  const type = Array.isArray(value) ? "array" : value === null ? "null" : typeof value;
  if (schema.type && schema.type !== type) return [`${path || "/"}: expected ${schema.type}, got ${type}`];
  if (schema.pattern && typeof value === "string" && !new RegExp(schema.pattern).test(value))
    problems.push(`${path}: "${value}" does not match ${schema.pattern}`);
  if (type === "array" && schema.items)
    value.forEach((item, i) => problems.push(...validate(item, schema.items, `${path}/${i}`)));
  if (type === "object") {
    for (const key of schema.required ?? []) if (!(key in value)) problems.push(`${path}: missing required "${key}"`);
    for (const [key, child] of Object.entries(value)) {
      const sub = schema.properties?.[key] ?? schema.additionalProperties;
      if (sub === false) problems.push(`${path}: unknown key "${key}"`);
      else if (sub && sub !== true) problems.push(...validate(child, sub, `${path}/${key}`));
    }
  }
  return problems;
}

test("every module.json follows tooling/config/module.schema.json", () => {
  const schema = JSON.parse(readFileSync(join(ROOT, "tooling/config/module.schema.json"), "utf8"));
  const problems = discoverModules(ROOT).flatMap((m) => {
    const { manifestPath, ...manifest } = m;
    return validate(manifest, schema).map((problem) => `${relative(ROOT, manifestPath)}${problem}`);
  });
  assert.deepEqual(problems, []);
  // The validator itself catches what it must.
  assert.deepEqual(validate({ id: "Bad", title: "t", description: "d", files: [], extra: 1 }, schema).length, 2);
});

/** Test files in the buyer-facing trees: whatever sits under a test* folder. */
function testFiles() {
  /** @type {string[]} */
  const found = [];
  const walk = (dir, inTests) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith(".")) continue;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (walkable(path)) walk(path, inTests || /^test/.test(entry.name));
      } else if (inTests && /\.(tsx?|mjs|js)$/.test(entry.name)) found.push(relative(ROOT, path).split("\\").join("/"));
    }
  };
  for (const top of ["apps", "packages", "backend"]) walk(join(ROOT, top), false);
  return found;
}

/**
 * The repo file a relative (or apps/extension `@/`) import names, or null
 * for a package import.
 */
function resolveImport(from, specifier) {
  let base;
  if (specifier.startsWith("./") || specifier.startsWith("../")) base = join(dirname(from), specifier);
  else if (specifier.startsWith("@/") && from.startsWith("apps/extension/"))
    base = join("apps/extension", specifier.slice(2));
  else return null;
  const candidates = ["", ".ts", ".tsx", ".js", ".mjs", "/index.ts", "/index.tsx", "/index.js"].map(
    (ext) => `${base}${ext}`,
  );
  const hit = candidates.find((file) => existsSync(join(ROOT, file)) && readdirSafe(join(ROOT, file)) === null);
  return hit ? hit.split("\\").join("/") : null;
}

/** null for a file, the entries for a folder. */
function readdirSafe(path) {
  try {
    return readdirSync(path);
  } catch {
    return null;
  }
}

test("a test that imports a module's file is pruned with it (or with a module that needs it)", () => {
  const modules = discoverModules(ROOT).filter((m) => m.removable !== false);
  /** Modules that go when `id` goes: itself and everything that depends on it, transitively. */
  const goesWith = (id) => {
    const out = new Set([id]);
    for (let grew = true; grew;) {
      grew = false;
      for (const m of modules) {
        if (!out.has(m.id) && (m.dependsOn ?? []).some((dep) => out.has(dep))) {
          out.add(m.id);
          grew = true;
        }
      }
    }
    return out;
  };
  const problems = [];
  const files = testFiles();
  assert.ok(
    files.some((f) => f.startsWith("packages/core-auth/test/")),
    "the walk finds the package tests",
  );
  for (const file of files) {
    const source = readFileSync(join(ROOT, file), "utf8");
    for (const match of source.matchAll(/(?:from\s+|import\s*\(\s*|import\s+)["']([^"']+)["']/g)) {
      const target = resolveImport(file, match[1]);
      if (target === null) continue;
      for (const m of modules) {
        if (!owns(m, target)) continue;
        const pruners = goesWith(m.id);
        if (!modules.some((other) => pruners.has(other.id) && owns(other, file)))
          problems.push(
            `${file} imports ${target}, which ${m.id} owns: list the test in ${m.id}'s files, or dropping ${m.id} breaks the typecheck`,
          );
      }
    }
  }
  assert.deepEqual(problems, []);
});
