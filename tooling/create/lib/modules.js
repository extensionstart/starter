/**
 * Module manifest discovery + keep/drop resolution + prune plan building.
 * Discovery, markersIntact and buildPlan read the tree; resolveSelection,
 * resolveBackend and planEnvAndPermissions are pure (unit tested in
 * test/modules.test.js and test/backend.test.js).
 */
import { readdirSync, readFileSync, existsSync, statSync } from "node:fs";
import { basename, join, resolve, sep } from "node:path";
import { hasMarker } from "./prune.js";

/** Build and dependency folders the tree walks skip. */
const SKIP_DIRS = new Set(["node_modules", "dist", "coverage", "test-results"]);

/**
 * Whether a walk over the clone enters this directory: not build or
 * dependency output, not a dot-folder, and not a nested checkout (its own
 * `.git`: a stray clone, a worktree, a submodule), whose files are not
 * this clone's.
 * @param {string} path the directory
 */
export function walkable(path) {
  const name = basename(path);
  return !SKIP_DIRS.has(name) && !name.startsWith(".") && !existsSync(join(path, ".git"));
}

/**
 * The package.json of the workspace root and of every package the
 * `packages:` list of pnpm-workspace.yaml names (a folder, or `dir/*`).
 * @param {string} root repo root
 */
export function workspacePackages(root) {
  const yaml = readFileSync(join(root, "pnpm-workspace.yaml"), "utf8");
  const list = /^packages:[ \t]*\n((?:[ \t#].*\n?|\n)*)/m.exec(yaml)?.[1] ?? "";
  const dirs = [...list.matchAll(/^[ \t]*-[ \t]*["']?([^"'\s#!]+)["']?/gm)].flatMap(([, glob]) => {
    if (!glob.endsWith("/*")) return [glob];
    const parent = glob.slice(0, -2);
    return existsSync(join(root, parent)) ? readdirSync(join(root, parent)).map((name) => join(parent, name)) : [];
  });
  return ["", ...dirs].map((dir) => join(root, dir, "package.json")).filter((path) => existsSync(path));
}

/**
 * `--scope minimal`: the optional modules a monetized popup extension needs.
 * billing + paywall are the revenue path (auth is core and always kept); `site`
 * stays because every CWS listing needs a privacy-policy/landing page. The
 * side panel and broadcasts are dropped; each is one
 * `git checkout` away if the product grows into it.
 */
export const SCOPE_MINIMAL_KEEP = ["billing", "paywall", "site"];

/**
 * Find every module.json in the repo (skipping build/dep dirs) and parse it.
 * @param {string} root repo root
 */
export function discoverModules(root) {
  /** @type {any[]} */
  const modules = [];
  const walk = (dir, depth) => {
    if (depth > 6) return;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (walkable(join(dir, entry.name))) walk(join(dir, entry.name), depth + 1);
      } else if (entry.name === "module.json") {
        const manifestPath = join(dir, entry.name);
        const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
        modules.push({ ...manifest, manifestPath });
      }
    }
  };
  walk(root, 0);
  modules.sort((a, b) => a.id.localeCompare(b.id));
  return modules;
}

/**
 * Resolve the final keep/drop sets. Core (`removable: false`) modules are
 * always kept; dependencies of kept modules are force-kept (rule 3 of
 * https://extensionstart.com/docs/guides/modules/), recorded in
 * `forcedKeeps` so the CLI can explain itself.
 *
 * `exclude` names modules that must not ship (the backend stack not
 * chosen): they are dropped, and so is every module that needs one,
 * directly or through another, instead of pulling it back in; the ones the
 * buyer asked for are recorded in `forcedDrops`. `pinned` modules stay
 * whatever they need (the wizard can no longer prune them).
 * @param {any[]} modules
 * @param {string[]} keepOptionalIds optional-module ids the buyer keeps
 * @param {{ exclude?: string[], pinned?: string[] }} [options]
 * @returns {{ keep: string[], drop: string[], forcedKeeps: string[], forcedDrops: string[] }}
 */
export function resolveSelection(modules, keepOptionalIds, { exclude = [], pinned = [] } = {}) {
  const byId = new Map(modules.map((m) => [m.id, m]));
  const unknown = keepOptionalIds.filter((id) => !byId.has(id));
  if (unknown.length > 0) {
    throw new Error(`Unknown module id(s): ${unknown.join(", ")}. Known: ${[...byId.keys()].join(", ")}`);
  }
  const internal = keepOptionalIds.filter((id) => byId.get(id)?.internal === true);
  if (internal.length > 0) {
    throw new Error(`Module(s) ${internal.join(", ")} are seller-internal and always pruned: remove them from --keep.`);
  }

  // Everything that needs an excluded module goes with it.
  const excluded = new Set(exclude);
  /** @type {string[]} */
  const forcedDrops = [];
  for (let grew = true; grew;) {
    grew = false;
    for (const m of modules) {
      if (excluded.has(m.id) || pinned.includes(m.id)) continue;
      const needs = (m.dependsOn ?? []).find((dep) => excluded.has(dep));
      if (needs === undefined) continue;
      excluded.add(m.id);
      if (keepOptionalIds.includes(m.id)) forcedDrops.push(`${m.id} (needs ${needs})`);
      grew = true;
    }
  }

  const keep = new Set(modules.filter((m) => m.removable === false && !excluded.has(m.id)).map((m) => m.id));
  for (const id of keepOptionalIds) if (!excluded.has(id)) keep.add(id);

  /** @type {string[]} */
  const forcedKeeps = [];
  let changed = true;
  while (changed) {
    changed = false;
    for (const id of keep) {
      for (const dep of byId.get(id)?.dependsOn ?? []) {
        if (excluded.has(dep)) continue; // only a pinned module gets here
        if (!byId.has(dep)) throw new Error(`Module "${id}" depends on unknown module "${dep}"`);
        if (!keep.has(dep)) {
          keep.add(dep);
          forcedKeeps.push(`${dep} (required by ${id})`);
          changed = true;
        }
      }
    }
  }
  const drop = modules.filter((m) => !keep.has(m.id)).map((m) => m.id);
  return { keep: [...keep], drop, forcedKeeps, forcedDrops };
}

/**
 * Whether the wizard can still drop `module` cleanly: every wiring file it
 * lists (and the tree still has) carries a `module:<id>` marker. The first
 * run strips all markers unless --keep-markers; after that a drop would
 * delete the module's files and leave its imports in place. A module with
 * no wiring can always go.
 * @param {string} root
 * @param {{ id: string, wiring?: string[] }} module
 */
export function markersIntact(root, module) {
  return (module.wiring ?? []).every((file) => {
    const abs = resolve(root, file);
    return (
      !existsSync(abs) ||
      readFileSync(abs, "utf8")
        .split("\n")
        .some((line) => hasMarker(line, module.id))
    );
  });
}

/**
 * The backend stack for this run. A configured clone ships one stack, so a
 * re-run defaults to it (defaulting to firebase would plan to delete the
 * clone's only backend); a fresh kit ships both and defaults to firebase.
 * A requested stack the clone no longer ships is an error, not a plan.
 * @param {string | null} requested --backend value, or the interactive answer
 * @param {string[]} availableIds backend-* module ids present in this tree
 * @returns {"firebase" | "supabase"}
 */
export function resolveBackend(requested, availableIds) {
  const shipped = availableIds.map((id) => id.replace(/^backend-/, ""));
  if (requested !== null) {
    if (shipped.length > 0 && !shipped.includes(requested)) {
      throw new Error(
        `This clone ships the ${shipped.join(" and ")} backend only; --backend ${requested} needs a fresh clone of the kit.`,
      );
    }
    return /** @type {"firebase" | "supabase"} */ (requested);
  }
  return shipped.length === 1 ? /** @type {"firebase" | "supabase"} */ (shipped[0]) : "firebase";
}

/**
 * Env vars / permissions removable with the dropped modules: only those no
 * kept module still lists (the shared-owner rule, rule 5 of
 * https://extensionstart.com/docs/guides/modules/).
 * @param {any[]} modules
 * @param {Set<string>} dropSet
 */
export function planEnvAndPermissions(modules, dropSet) {
  const keptEnv = new Set();
  const keptPerms = new Set();
  const droppedEnv = new Set();
  const droppedPerms = new Set();
  for (const m of modules) {
    const env = (m.env ?? []).map((e) => e.name);
    const perms = [...(m.permissions ?? []), ...(m.hostPermissions ?? [])];
    if (dropSet.has(m.id)) {
      env.forEach((n) => droppedEnv.add(n));
      perms.forEach((p) => droppedPerms.add(p));
    } else {
      env.forEach((n) => keptEnv.add(n));
      perms.forEach((p) => keptPerms.add(p));
    }
  }
  return {
    envRemovals: [...droppedEnv].filter((n) => !keptEnv.has(n)),
    permissionRemovals: [...droppedPerms].filter((p) => !keptPerms.has(p)),
  };
}

/**
 * Expand a manifest `files` pattern (exact path or `dir/**`) into an
 * existing absolute path (or null). Refuses anything escaping the repo.
 * @param {string} root
 * @param {string} pattern
 */
function expandPattern(root, pattern) {
  const isTree = pattern.endsWith("/**");
  const rel = isTree ? pattern.slice(0, -3) : pattern;
  const abs = resolve(root, rel);
  if (abs !== root && !abs.startsWith(root + sep)) {
    throw new Error(`Refusing to touch a path outside the repo: ${pattern}`);
  }
  if (!existsSync(abs)) return null;
  return { path: abs, isDir: isTree || statSync(abs).isDirectory() };
}

/**
 * Build the full prune plan for the dropped modules. Read-only.
 * @param {string} root
 * @param {any[]} modules
 * @param {string[]} dropIds
 */
export function buildPlan(root, modules, dropIds) {
  const dropSet = new Set(dropIds);
  const dropped = modules.filter((m) => dropSet.has(m.id));

  const deletions = [];
  const backendSkipped = [];
  const wiringFiles = new Set();
  const depRemovals = new Set();

  for (const m of dropped) {
    for (const pattern of m.files ?? []) {
      // Feature modules leave their backend routes in place (self-contained
      // deploy; unused routes are harmless). A backend-* STACK module owns
      // its whole backend directory, so its patterns do delete.
      if (pattern.startsWith("backend/") && !m.id.startsWith("backend-")) {
        backendSkipped.push(pattern);
        continue;
      }
      const hit = expandPattern(root, pattern);
      if (hit) deletions.push(hit);
    }
    for (const file of m.wiring ?? []) {
      const abs = resolve(root, file);
      if (existsSync(abs)) wiringFiles.add(abs);
    }
    for (const dep of Object.keys(m.npmDependencies ?? {})) depRemovals.add(dep);
  }

  const { envRemovals, permissionRemovals } = planEnvAndPermissions(modules, dropSet);
  // A feature's backend files do go when their whole stack does.
  const deleted = (/** @type {string} */ path) =>
    deletions.some((d) => path === d.path || (d.isDir && path.startsWith(d.path + sep)));
  return {
    deletions,
    backendSkipped: backendSkipped.filter((pattern) => !deleted(resolve(root, pattern.replace(/\/\*\*$/, "")))),
    wiringFiles: [...wiringFiles],
    depRemovals: [...depRemovals],
    envRemovals,
    permissionRemovals,
  };
}
