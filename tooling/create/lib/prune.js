/**
 * The text transforms of a prune. The marker grammar
 * (https://extensionstart.com/docs/guides/modules/):
 *
 *   line marker:  a line containing `module:<id>` goes
 *   block marker: `module:<id>:start` through `module:<id>:end` goes, both included
 *
 * Blocks of different modules may nest, and stripping an outer block takes
 * the inner markers of any module with it.
 */
import { parseEnvLine } from "./env-file.js";

/**
 * True when `line` carries a marker for `id`, boundary-checked so `gate`
 * never matches `module:gate-x`.
 * @param {string} line
 * @param {string} id
 */
export function hasMarker(line, id) {
  const token = `module:${id}`;
  let from = 0;
  for (;;) {
    const idx = line.indexOf(token, from);
    if (idx === -1) return false;
    const after = line[idx + token.length];
    if (after === undefined || !/[-\w]/.test(after)) return true;
    from = idx + token.length;
  }
}

/**
 * Remove every marked line and block of the dropped modules.
 * @param {string} source
 * @param {string[]} dropIds
 * @param {string} [sourceName] used in error messages
 * @returns {{ output: string, removed: number }}
 */
export function stripMarkers(source, dropIds, sourceName) {
  const lines = source.split("\n");
  const out = [];
  let removed = 0;
  /** @type {string | null} token that ends the block being skipped */
  let endToken = null;

  for (const line of lines) {
    if (endToken !== null) {
      removed++;
      if (line.includes(endToken)) endToken = null;
      continue;
    }
    const id = dropIds.find((d) => hasMarker(line, d));
    if (id === undefined) {
      out.push(line);
      continue;
    }
    removed++;
    if (line.includes(`module:${id}:start`)) endToken = `module:${id}:end`;
    // A line marker or a stray end marker: only the line goes.
  }
  if (endToken !== null) {
    throw new Error(`Unterminated marker block: missing "${endToken}"${sourceName ? ` in ${sourceName}` : ""}`);
  }
  return { output: out.join("\n"), removed };
}

// The marker comments stripAllMarkers removes: JSX {/* module:<id> */},
// inline /* module:<id> */, HTML <!-- module:<id> -->, and line comments
// `// module:<id>`, which may carry trailing prose (the rest of the line is
// comment anyway). A `:start` or `:end` suffix is part of the token. Text
// outside a comment, like a `module:${id}` template literal, never matches:
// the id must be a `[-\w]+` literal right after a comment opener.
const MARKER_TOKEN = String.raw`module:[-\w]+(?::(?:start|end))?`;
const MARKER_RES = [
  new RegExp(String.raw`\{\s*/\*\s*${MARKER_TOKEN}\s*\*/\s*\}`, "g"), // JSX first: contains the CSS form
  new RegExp(String.raw`/\*\s*${MARKER_TOKEN}\s*\*/`, "g"),
  new RegExp(String.raw`<!--\s*${MARKER_TOKEN}\s*-->`, "g"),
  new RegExp(String.raw`//\s*${MARKER_TOKEN}\b.*$`, "g"), // rest of the line is comment by definition
];
// `# module:<id>` comments (YAML, shell) are opt-in per file type, because
// in CSS `#module:hover` is an id selector. The `#` must start the line or
// follow whitespace, as a YAML or shell comment does.
const HASH_MARKER_RE = new RegExp(String.raw`(?:^|\s)#\s*${MARKER_TOKEN}\b.*$`, "g");

/**
 * Remove every remaining `module:*` marker comment and keep all the code,
 * so a configured tree carries no pruner residue. stripMarkers removes the
 * marked code of dropped modules; this removes only the marker comments of
 * the kept ones. Idempotent.
 *
 * - a marker after code: the comment goes, the code stays
 * - a line that is only a marker (a block's start or end included): the line goes
 * - a block's contents stay
 * @param {string} source
 * @param {{ hashComments?: boolean }} [options] also strip `# module:<id>`
 *   comments (YAML and shell files only)
 * @returns {{ output: string, removed: number }} removed = lines touched
 */
export function stripAllMarkers(source, { hashComments = false } = {}) {
  const res = hashComments ? [...MARKER_RES, HASH_MARKER_RE] : MARKER_RES;
  const out = [];
  let removed = 0;
  for (const line of source.split("\n")) {
    let stripped = line;
    for (const re of res) stripped = stripped.replace(re, "");
    if (stripped === line) {
      out.push(line);
      continue;
    }
    removed++;
    stripped = stripped.replace(/[ \t]+$/, "");
    if (stripped.trim() !== "") out.push(stripped); // code that carried a marker
  }
  return { output: out.join("\n"), removed };
}

/**
 * Remove env vars from a dotenv template, the active `NAME=` lines and the
 * commented-out `#NAME=` slots alike. A paragraph (lines between blank
 * lines) goes with its comments only when every var in it goes.
 * @param {string} source
 * @param {string[]} removeNames
 */
export function pruneEnvExample(source, removeNames) {
  const remove = new Set(removeNames);
  const trailing = source.endsWith("\n") ? "\n" : "";
  const blocks = source.replace(/\n+$/, "").split(/\n{2,}/);
  /** @param {string} line */
  const varName = (line) => parseEnvLine(line)?.name;
  const kept = [];
  for (const block of blocks) {
    const lines = block.split("\n");
    const varNames = lines.map(varName).filter((n) => n !== undefined);
    if (varNames.length > 0 && varNames.every((n) => remove.has(n))) continue; // whole block goes
    const keptLines = lines.filter((l) => {
      const name = varName(l);
      return name === undefined || !remove.has(name);
    });
    kept.push(keptLines.join("\n"));
  }
  return kept.join("\n\n") + trailing;
}

/**
 * Remove quoted permission strings from wxt.config.ts's permission arrays.
 * Comment lines stay (they may name a permission in prose), and a line
 * that held only a removed entry goes.
 * @param {string} source
 * @param {string[]} perms
 */
export function removePermissions(source, perms) {
  const patterns = perms.map((perm) => {
    const q = `['"]${perm.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}['"]`;
    return [new RegExp(`${q}\\s*,\\s*`, "g"), new RegExp(`,\\s*${q}`, "g"), new RegExp(q, "g")];
  });
  const out = [];
  for (const line of source.split("\n")) {
    if (/^\s*(\/\/|\/\*|\*)/.test(line)) {
      out.push(line);
      continue;
    }
    let edited = line;
    for (const res of patterns) for (const re of res) edited = edited.replace(re, "");
    if (edited !== line && edited.trim() === "") continue;
    out.push(edited);
  }
  return out.join("\n");
}

const DEPENDENCY_SECTIONS = ["dependencies", "devDependencies", "peerDependencies", "peerDependenciesMeta"];

/**
 * The files a package script runs (`node ../payments/x/seed.mjs`): every
 * word that names a .js, .mjs, .cjs or .ts file, as written.
 * @param {string} command
 */
const scriptFiles = (command) => command.split(/[\s;&|()]+/).filter((word) => /^[\w./@-]+\.(?:[cm]?js|ts)$/.test(word));

/**
 * A package.json without the named dependencies (in every dependency
 * section), the `exports` entries that point at a file the prune deleted,
 * the `scripts` that run such a file (a dropped payment provider's
 * `seed:*`), and the dropped env variables a script sets inline (the e2e
 * build's `WXT_SUPABASE_URL=` on a Firebase clone). The source comes back
 * unchanged when none applies.
 * @param {string} jsonSource
 * @param {{ names?: string[], isGone?: (target: string) => boolean, env?: string[] }} drop
 *   isGone gets an export target or a script's file as written, relative
 *   to the package.
 */
export function prunePackageJson(jsonSource, { names = [], isGone = () => false, env = [] }) {
  const pkg = JSON.parse(jsonSource);
  let changed = false;
  for (const section of DEPENDENCY_SECTIONS) {
    for (const name of names) {
      if (pkg[section] && name in pkg[section]) {
        delete pkg[section][name];
        changed = true;
      }
    }
  }
  /** Every file path an export entry names: a string, or conditions nested in objects and arrays. */
  const targets = (entry) =>
    typeof entry === "string"
      ? [entry]
      : entry && typeof entry === "object"
        ? Object.values(entry).flatMap(targets)
        : [];
  if (pkg.exports && typeof pkg.exports === "object" && !Array.isArray(pkg.exports)) {
    for (const [subpath, entry] of Object.entries(pkg.exports)) {
      if (targets(entry).some(isGone)) {
        delete pkg.exports[subpath];
        changed = true;
      }
    }
  }
  if (pkg.scripts && typeof pkg.scripts === "object") {
    for (const [name, command] of Object.entries(pkg.scripts)) {
      if (typeof command === "string" && scriptFiles(command).some(isGone)) {
        delete pkg.scripts[name];
        changed = true;
        continue;
      }
      if (typeof command !== "string") continue;
      const kept = env.reduce(
        (cmd, variable) => cmd.replace(new RegExp(`(^|\\s)${variable}=\\S*\\s+`, "g"), "$1"),
        command,
      );
      if (kept !== command) {
        pkg.scripts[name] = kept;
        changed = true;
      }
    }
  }
  return changed ? JSON.stringify(pkg, null, 2) + "\n" : jsonSource;
}
