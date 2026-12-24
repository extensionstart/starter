/**
 * Guard: the module.json manifests agree with the tree. They follow the
 * schema, their paths resolve, their markers and wiring match, every
 * manifest permission and WXT_ variable has an owner, and every test is
 * pruned with the code it imports. It runs on the real tree, in the kit
 * and in a configured clone alike; only the marker check skips once the
 * wizard has pruned, because the prune strips the markers.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, dirname, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { globSync } from "node:fs";
import { discoverModules, walkable } from "../lib/modules.js";
import { parseEnvLine } from "../lib/env-file.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../..");

const present = (id) => discoverModules(ROOT).some((m) => m.id === id);
// The wizard always drops one backend stack, and it strips the markers as it
// goes. (It also takes the files it deletes out of the kept manifests, so
// the path check still runs.)
const PRUNED = !(present("backend-firebase") && present("backend-supabase"))
  ? "the wizard pruned this clone and stripped its markers"
  : false;

function resolves(pattern) {
  if (pattern.includes("*")) return globSync(pattern, { cwd: ROOT }).length > 0;
  return existsSync(join(ROOT, pattern));
}

test("every module.json files/wiring path resolves", () => {
  const modules = discoverModules(ROOT);
  if (!PRUNED) assert.ok(modules.length >= 10, `expected the full manifest set, found ${modules.length}`);
  const missing = [];
  for (const m of modules) {
    for (const key of ["files", "wiring"]) {
      for (const pattern of m[key] ?? []) {
        if (!resolves(pattern)) missing.push(`${relative(ROOT, m.manifestPath)} "${key}": ${pattern}`);
      }
    }
  }
  // A renamed or deleted file (YourFeature.tsx, say) stays listed in the
  // manifests that name it until they change too.
  assert.deepEqual(
    missing,
    [],
    `These module.json entries name a path that is gone. After renaming or deleting a file, ` +
      `rename or remove it in the manifest too:\n  ${missing.join("\n  ")}`,
  );
});

/** True when `file` (repo-relative) is one of the module's own files. */
const owns = (m, file) =>
  (m.files ?? []).some((p) => (p.endsWith("/**") ? file.startsWith(p.slice(0, -2)) : file === p));

/**
 * Every `module:<id>` marker comment in the trees the pruner edits, as
 * [id, repo-relative file]. Files of seller-internal modules are skipped:
 * they never reach a clone, and the seller docs quote the grammar.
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
      if (!/\.(tsx?|jsx?|mjs|cjs|css|html|astro|ya?ml|md|example)$/.test(entry.name)) continue;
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
 * `host_permissions:`) value: every quoted string in its array literals,
 * on whichever browser branch.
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
      `wxt.config.ts asks for ${key} that no module.json names. Add them to "${field}" in the module.json of the ` +
        `feature that needs them. A feature of your own gets one: https://extensionstart.com/docs/guides/modules/`,
    );
    assert.deepEqual(
      [...declared].filter((p) => !requested.has(p)),
      [],
      `A module.json names ${field} that wxt.config.ts does not ask for. Add them there, or remove them from the manifest`,
    );
  }
  assert.ok(manifestPermissions("permissions").has("storage"), "the parser finds the arrays");
});

test("the extension env template and the modules name the same WXT_ variables, commented-out slots included", () => {
  const template = readFileSync(join(ROOT, "apps/extension/.env.example"), "utf8");
  const modules = discoverModules(ROOT);
  // Backend-only vars (secrets, BILLING_*) live in backend templates.
  const declared = modules.flatMap((m) => (m.env ?? []).map((e) => e.name)).filter((name) => name.startsWith("WXT_"));
  assert.deepEqual(
    declared.filter((name) => !template.includes(name)),
    [],
    "A module.json names WXT_ variables that apps/extension/.env.example lacks. Add a line for each there",
  );
  const owned = new Set(modules.flatMap((m) => (m.env ?? []).map((e) => e.name)));
  const names = template
    .split("\n")
    .map((line) => parseEnvLine(line)?.name)
    .filter((name) => name !== undefined && name.startsWith("WXT_"));
  // WXT_API_URL ships in every clone (sign-out calls /auth/revoke even without billing).
  assert.ok(names.includes("WXT_API_URL"), "the template parses");
  assert.deepEqual(
    names.filter((name) => !owned.has(name)),
    [],
    'apps/extension/.env.example has WXT_ variables that no module.json names. Add them to "env" in the module.json of the feature that reads them',
  );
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

test("every module.json follows tooling/config/module.schema.json, its paths the only patterns the pruner expands", () => {
  const schema = JSON.parse(readFileSync(join(ROOT, "tooling/config/module.schema.json"), "utf8"));
  const problems = discoverModules(ROOT).flatMap((m) => {
    const { manifestPath, ...manifest } = m;
    return validate(manifest, schema).map((problem) => `${relative(ROOT, manifestPath)}${problem}`);
  });
  // Paths are exact files or a trailing dir/**, never a URL.
  for (const m of discoverModules(ROOT)) {
    for (const pattern of m.files ?? [])
      if (pattern.slice(0, pattern.endsWith("/**") ? -3 : undefined).includes("*") || /^[a-z]+:\/\//.test(pattern))
        problems.push(`${m.id} files: ${pattern}`);
    for (const file of m.wiring ?? [])
      if (file.includes("*") || /^[a-z]+:\/\//.test(file)) problems.push(`${m.id} wiring: ${file}`);
  }
  assert.deepEqual(problems, []);
  // The validator itself catches what it must.
  assert.deepEqual(validate({ id: "Bad", title: "t", description: "d", files: [], extra: 1 }, schema).length, 2);
});

/** Test files in the trees a clone keeps: whatever sits under a test* folder. */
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
