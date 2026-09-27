/**
 * The module manifests (module.json): finding them, resolving what a run
 * keeps and drops, and building the prune plan. The rules are in
 * https://extensionstart.com/docs/guides/modules/.
 */
import { readdirSync, readFileSync, existsSync, statSync } from "node:fs";
import { basename, join, resolve, sep } from "node:path";
import { hasMarker } from "./prune.js";

/** Build and dependency folders the tree walks skip. */
const SKIP_DIRS = new Set(["node_modules", "dist", "coverage", "test-results"]);
/** Build output in a folder whose name the source also uses: tsc compiles the functions to lib/. */
const SKIP_PATHS = [join("backend", "functions", "lib")];

/**
 * Whether a walk over the clone enters this directory: not build or
 * dependency output, not a dot-folder, and not a nested checkout (its own
 * `.git`: a stray clone, a worktree, a submodule), whose files are not
 * this clone's.
 * @param {string} path the directory
 */
export function walkable(path) {
  const name = basename(path);
  return (
    !SKIP_DIRS.has(name) &&
    !name.startsWith(".") &&
    !SKIP_PATHS.some((skip) => path.endsWith(sep + skip)) &&
    !existsSync(join(path, ".git"))
  );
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
 * Every module.json in the repo, parsed, with its path as `manifestPath`.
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
 * The final keep and drop sets. `removable: false` modules are always kept,
 * and a kept module's dependencies are kept too (rule 3 of the modules
 * guide), listed in `forcedKeeps` so the wizard can say why.
 *
 * `exclude` names modules that must not ship (the backend stack not
 * chosen). They are dropped, and so is every module that needs one,
 * directly or through another, instead of pulling it back in; the ones the
 * buyer kept or cannot drop are listed in `forcedDrops`. `pinned` modules
 * stay whatever they need, because the wizard can no longer prune them.
 * @param {any[]} modules
 * @param {string[]} keepOptionalIds optional-module ids the buyer keeps
 * @param {{ exclude?: string[], pinned?: string[] }} [options]
 * @returns {{ keep: string[], drop: string[], forcedKeeps: string[], forcedDrops: string[] }}
 */
export function resolveSelection(modules, keepOptionalIds, { exclude = [], pinned = [] } = {}) {
  const byId = new Map(modules.map((m) => [m.id, m]));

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
      if (keepOptionalIds.includes(m.id) || m.removable === false) forcedDrops.push(`${m.id} (needs ${needs})`);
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
 * lists (and the tree still has) carries a `module:<id>` marker. Without
 * them a drop would delete the module's files and leave its imports. A
 * module with no wiring can always go.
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
 * rerun defaults to it (defaulting to firebase would plan to delete the
 * clone's only backend); a fresh kit ships both and defaults to firebase.
 * Asking for a stack the clone no longer ships is an error.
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
 * The env vars and permissions the dropped modules take with them: only
 * those no kept module still lists (rule 5 of the modules guide).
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
 * A manifest `files` pattern (an exact path or `dir/**`) as an existing
 * absolute path, or null. Refuses anything outside the repo.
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
 * Modules whose backend/ files go with them: a backend-* stack module owns
 * its whole backend folder, and a payments-* provider module owns its
 * adapter and seed (the provider switch that imports the adapter carries
 * its wiring markers).
 */
const OWNS_BACKEND_FILES = /^(backend|payments)-/;

/**
 * The prune plan for the dropped modules. Reads the tree, writes nothing.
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
      // A feature module leaves its backend routes in place: the function
      // deploys on its own, and an unused route is harmless.
      if (pattern.startsWith("backend/") && !OWNS_BACKEND_FILES.test(m.id)) {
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
  // A feature's backend files do go when their whole stack goes.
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
