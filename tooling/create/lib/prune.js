/**
 * Pure text transforms for module pruning: no fs, no prompts, fully unit
 * tested (test/prune.test.js). The marker grammar lives in
 * https://extensionstart.com/docs/guides/modules/ :
 *
 *   line marker:  any line containing `module:<id>` is removed
 *   block marker: `module:<id>:start` … `module:<id>:end` (inclusive) removed
 *
 * Blocks of DIFFERENT modules may nest; stripping an outer block consumes
 * inner markers of any module.
 */
import { parseEnvLine } from "./env-file.js";

/**
 * True when `line` carries a marker for `id` (boundary-checked so `gate`
 * never matches `module:paywall-x`).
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
 * Remove all marked lines/blocks of the dropped module ids.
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
    // plain line marker or stray end marker: just drop the line
  }
  if (endToken !== null) {
    throw new Error(`Unterminated marker block: missing "${endToken}"${sourceName ? ` in ${sourceName}` : ""}`);
  }
  return { output: out.join("\n"), removed };
}

// Marker-comment forms stripAllMarkers removes (the grammar in
// https://extensionstart.com/docs/guides/modules/):
// JSX children {/* module:<id> */}, CSS/TS inline /* module:<id> */,
// HTML <!-- module:<id> -->, and line comments `// module:<id> …`.
// `:start`/`:end` block suffixes are part of the same token. The line-comment
// form may carry trailing prose (`// module:x — note`): the `//` makes the
// rest of the line dead text anyway. Non-comment text like `module:<id>`
// grammar docs or `module:${id}` template literals never matches (the id must
// be a `[-\w]+` literal directly after a comment opener).
const MARKER_TOKEN = String.raw`module:[-\w]+(?::(?:start|end))?`;
const MARKER_RES = [
  new RegExp(String.raw`\{\s*/\*\s*${MARKER_TOKEN}\s*\*/\s*\}`, "g"), // JSX first: contains the CSS form
  new RegExp(String.raw`/\*\s*${MARKER_TOKEN}\s*\*/`, "g"),
  new RegExp(String.raw`<!--\s*${MARKER_TOKEN}\s*-->`, "g"),
  new RegExp(String.raw`//\s*${MARKER_TOKEN}\b.*$`, "g"), // rest of the line is comment by definition
];
// `# module:<id>` comments (YAML workflows, shell), opt-in per file type: in
// CSS, `#module:hover` is an id selector, not a comment. The `#` must start
// the line or follow whitespace, as a YAML or shell comment does.
const HASH_MARKER_RE = new RegExp(String.raw`(?:^|\s)#\s*${MARKER_TOKEN}\b.*$`, "g");

/**
 * Remove EVERY remaining `module:*` marker comment while keeping all code:
 * the wizard's final cleanup so a configured tree carries zero pruner residue.
 * Contrast with stripMarkers: that one removes the marked
 * CODE of dropped modules; this one removes only the marker COMMENTS of the
 * kept ones. Idempotent.
 *
 * - line marker appended to code: the comment goes, the code stays
 * - standalone marker line (incl. `:start`/`:end` block bounds): line removed
 * - block CONTENTS are kept; only the bounding marker lines disappear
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
    if (stripped.trim() !== "") out.push(stripped); // code + marker suffix
    // else: the line was only a marker, so it goes
  }
  return { output: out.join("\n"), removed };
}

/**
 * Remove env vars (and their now-orphaned comment blocks) from a dotenv
 * template: the active `NAME=` lines and the commented-out `#NAME=` slots
 * alike. A comment block is removed only when ALL vars under it go.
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
 * Remove quoted permission strings from wxt.config.ts permission arrays.
 * Comment lines are left alone (they may name a permission in prose), and
 * a line that held only the removed entry goes with it.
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
 * The script files a package script's command runs (`node ../payments/x/seed.mjs`):
 * every word that names a .js, .mjs, .cjs or .ts file, as written.
 * @param {string} command
 */
const scriptFiles = (command) => command.split(/[\s;&|()]+/).filter((word) => /^[\w./@-]+\.(?:[cm]?js|ts)$/.test(word));

/**
 * A package.json without the named dependencies (in every dependency
 * section), without the `exports` entries that point at a file `isGone`
 * says the prune deleted, and without the `scripts` that run such a file
 * (a dropped payment provider's `seed:*`). The source comes back unchanged
 * when none applies.
 * @param {string} jsonSource
 * @param {{ names?: string[], isGone?: (target: string) => boolean }} drop
 *   isGone: gets an export target or a script's file as written, relative
 *   to the package
 */
export function prunePackageJson(jsonSource, { names = [], isGone = () => false }) {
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
  /** Every file path an export entry names (a string, or conditions nested in objects and arrays). */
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
      }
    }
  }
  return changed ? JSON.stringify(pkg, null, 2) + "\n" : jsonSource;
}
