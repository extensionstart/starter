/**
 * The checks after the prune: the repo's own typecheck (and unit tests
 * with --with-tests) on the pruned tree, plus the lockfile sync and the
 * formatting CI expects. Each check is one line, and what it printed shows
 * only when it fails (--verbose streams it).
 */
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import process from "node:process";
import { isVerbose, print, printCaptured, task } from "./output.js";
import { runCaptured } from "./run.js";

/**
 * pnpm with its output kept: true when it passed, else the error, which
 * carries the output.
 * @param {string} root
 * @param {string[]} args
 * @returns {Promise<true | { error: unknown }>}
 */
async function pnpm(root, args) {
  try {
    await runCaptured("pnpm", args, { cwd: root, inherit: isVerbose() });
    return true;
  } catch (error) {
    return { error };
  }
}

/**
 * pnpm with its output printed only when it fails.
 * @param {string} root
 * @param {string[]} args
 */
async function pnpmQuiet(root, args) {
  const result = await pnpm(root, args);
  if (result === true) return true;
  printCaptured(result.error);
  return false;
}

/**
 * The prune edits package.json files and deletes workspace packages, so
 * pnpm-lock.yaml stops matching the tree and CI's
 * `pnpm install --frozen-lockfile` would refuse your first push.
 * Resync it when dependencies are installed; a clone without node_modules
 * gets a matching lockfile from its first `pnpm install` anyway.
 * @param {string} root repo root
 * @param {(root: string, args: string[]) => Promise<boolean>} [run]
 * @returns {Promise<"synced" | "skipped" | "failed">}
 */
export async function syncLockfile(root, run = pnpmQuiet) {
  if (!existsSync(join(root, "node_modules"))) return "skipped";
  // With CI set (a headless run in a pipeline), pnpm defaults to
  // --frozen-lockfile, which refuses the very change this sync writes.
  return (await run(root, ["install", "--prefer-offline", "--no-frozen-lockfile"])) ? "synced" : "failed";
}

/**
 * The apply phase strips marker comments and whole blocks, which can leave
 * code Prettier lays out differently (a one-item array its marker kept on
 * three lines, a doubled blank line), and CI checks formatting. Format the
 * files it wrote with the repo's own config when dependencies are
 * installed; without them, `pnpm format` after the first install does it.
 * @param {string} root repo root
 * @param {string[]} files paths the apply phase wrote
 * @param {(root: string, args: string[]) => Promise<boolean>} [run]
 * @returns {Promise<"formatted" | "skipped" | "failed">}
 */
export async function formatWritten(root, files, run = pnpmQuiet) {
  const present = files.filter((file) => existsSync(file));
  if (present.length === 0 || !existsSync(join(root, "node_modules"))) return "skipped";
  return (await run(root, ["exec", "prettier", "--write", "--ignore-unknown", "--log-level", "warn", ...present]))
    ? "formatted"
    : "failed";
}

/**
 * Format files of another folder with the Prettier installed in `root`.
 * The folder's own config and .prettierignore apply. Throws when Prettier
 * fails; the error carries what it printed.
 * @param {string} root the repo whose Prettier runs
 * @param {string} tree the folder to format in
 * @param {string[]} files relative to `tree`
 */
export async function formatTree(root, tree, files) {
  if (files.length === 0) return;
  const prettier = createRequire(join(root, "package.json")).resolve("prettier/bin/prettier.cjs");
  await runCaptured(process.execPath, [prettier, "--write", "--ignore-unknown", "--log-level", "warn", ...files], {
    cwd: tree,
    inherit: isVerbose(),
  });
}

/**
 * Bring pnpm-lock.yaml in line with the package.json files, without
 * installing anything. Throws when pnpm fails; the error carries what it
 * printed.
 * @param {string} tree
 * @param {string[]} [flags]
 */
export async function lockTree(tree, flags = []) {
  // --no-frozen-lockfile for the same reason as in syncLockfile.
  const args = ["install", "--lockfile-only", "--no-frozen-lockfile", "--prefer-offline", ...flags];
  await runCaptured("pnpm", args, { cwd: tree, inherit: isVerbose() });
}

/**
 * One check as one line: "✓ Typecheck passed", or ✗ with what it printed.
 * @param {string} root
 * @param {string} text
 * @param {Array<{ args: string[], bestEffort?: boolean }>} commands run in
 *   order; the first failure stops the check unless it is best-effort
 * @param {(line?: string) => void} log
 */
async function gate(root, text, commands, log) {
  try {
    await task(
      text,
      async () => {
        for (const { args, bestEffort = false } of commands) {
          const result = await pnpm(root, args);
          if (result !== true && !bestEffort) throw result.error;
        }
      },
      { done: `${text} passed`, failed: `${text} failed`, log },
    );
    return true;
  } catch (error) {
    printCaptured(error, log);
    return false;
  }
}

/**
 * The typecheck, and the unit tests when asked. Needs node_modules.
 * @param {string} root repo root
 * @param {{ tests?: boolean, log?: (line?: string) => void }} options
 * @returns {Promise<{ typecheck: boolean, tests?: boolean }>} whether each passed
 */
export async function runVerify(root, { tests = false, log = print } = {}) {
  // WXT's generated .wxt/types still point at pruned files, so regenerate
  // them before typechecking (`pnpm install` runs this too, as postinstall).
  const typecheck = await gate(
    root,
    "Typecheck",
    [
      { args: ["--filter", "@extensionstart/extension", "exec", "wxt", "prepare"], bestEffort: true },
      { args: ["typecheck"] },
    ],
    log,
  );
  if (!tests) return { typecheck };
  return { typecheck, tests: await gate(root, "Unit tests", [{ args: ["test"] }], log) };
}
