/**
 * Verify pass: run the repo's own gates (typecheck, optionally unit tests)
 * on the pruned tree and report pass/fail. Each gate is one line; what it
 * printed shows only when it fails (--verbose streams it).
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { isVerbose, print, printCaptured, task } from "./output.js";
import { runCaptured } from "./run.js";

/**
 * pnpm with its output kept: true when it passed, else the error, which
 * carries the output for the caller to print.
 * @param {string} root
 * @param {string[]} args
 * @returns {Promise<true | { error: unknown }>}
 */
async function pnpm(root, args) {
  try {
    // turbo's "update available" box is noise in a setup run.
    const env = { ...process.env, TURBO_NO_UPDATE_NOTIFIER: "1" };
    await runCaptured("pnpm", args, { cwd: root, env, inherit: isVerbose() });
    return true;
  } catch (error) {
    return { error };
  }
}

/** pnpm with its output printed only when it fails. */
async function pnpmQuiet(root, args) {
  const result = await pnpm(root, args);
  if (result === true) return true;
  printCaptured(result.error);
  return false;
}

/**
 * Pruning edits package.json (a dropped module's npm deps) and deletes
 * workspace packages, so pnpm-lock.yaml stops matching the tree, and CI's
 * `pnpm install --frozen-lockfile` refuses the buyer's first push. Re-sync
 * it when dependencies are installed; a clone without node_modules gets a
 * matching lockfile from its first `pnpm install` anyway.
 * @param {string} root repo root
 * @param {(root: string, args: string[]) => Promise<boolean>} [run]
 * @returns {Promise<"synced" | "skipped" | "failed">}
 */
export async function syncLockfile(root, run = pnpmQuiet) {
  if (!existsSync(join(root, "node_modules"))) return "skipped";
  // Explicit: with CI set (a headless run in a pipeline), pnpm defaults to
  // --frozen-lockfile, which refuses exactly the change this sync writes.
  return (await run(root, ["install", "--prefer-offline", "--no-frozen-lockfile"])) ? "synced" : "failed";
}

/**
 * The apply phase strips marker comments and whole blocks, which can leave
 * code Prettier lays out differently (a one-item array only its marker kept
 * on three lines, a doubled blank line), and CI checks formatting. Format
 * the files it wrote with the repo's own config when dependencies are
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
 * One gate as one line: "✓ Typecheck passed", or ✗ with what it printed.
 * @param {string} root
 * @param {string} text
 * @param {Array<{ args: string[], bestEffort?: boolean }>} commands run in
 *   order; the first failure stops the gate unless it is best-effort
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
 * @param {string} root repo root
 * @param {{ tests?: boolean, log?: (line?: string) => void }} options
 * @returns {Promise<{ ran: boolean, typecheck?: boolean, tests?: boolean }>}
 */
export async function runVerify(root, { tests = false, log = print } = {}) {
  if (!existsSync(join(root, "node_modules"))) {
    log("  ! node_modules missing: run `pnpm install` first, then `pnpm format` and `pnpm typecheck`.");
    return { ran: false };
  }
  // WXT's generated .wxt/types (auto-import declarations) still reference
  // pruned files (and machine-absolute paths): regenerate from the pruned
  // tree before typechecking. `pnpm install` runs this too (postinstall).
  const typecheck = await gate(
    root,
    "Typecheck",
    [
      { args: ["--filter", "@extensionstart/extension", "exec", "wxt", "prepare"], bestEffort: true },
      { args: ["typecheck"] },
    ],
    log,
  );
  /** @type {{ ran: boolean, typecheck: boolean, tests?: boolean }} */
  const summary = { ran: true, typecheck };
  if (tests) summary.tests = await gate(root, "Unit tests", [{ args: ["turbo", "run", "test"] }], log);
  return summary;
}
