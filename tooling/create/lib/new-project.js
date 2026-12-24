/**
 * `pnpm create extstart my-extension`: a new extension from the public
 * starter. It copies the starter into a new folder with git, names that
 * remote `upstream` (your own `origin` comes later, and the starter's
 * release tags stay fetchable for updates), installs, and hands over to the
 * new clone's own wizard, which asks the questions. Without a folder the
 * wizard configures the clone it runs in, as before.
 */
import { existsSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import process from "node:process";

import { color as c } from "./prompts.js";
import { run, runCaptured } from "./run.js";

/** The public starter. EXTSTART_STARTER_URL overrides it (the wizard's tests clone a local repo). */
export const starterUrl = (env = process.env) =>
  env["EXTSTART_STARTER_URL"] || "https://github.com/extensionstart/starter.git";

/**
 * The folder argument, when the run starts a new extension: the first
 * argument, when it is not an option. Option values always follow their
 * flag, so a first word can only be a folder.
 * @param {string[]} argv
 * @returns {{ folder: string, rest: string[] } | null}
 */
export function folderArg(argv) {
  const [first, ...rest] = argv;
  if (first === undefined || first.startsWith("-")) return null;
  return { folder: first, rest };
}

/**
 * Why the new extension cannot go into `target`, or null when it can: a
 * file there, or a folder that is not empty.
 * @param {string} target absolute path
 */
export function targetProblem(target) {
  if (!existsSync(target)) return null;
  try {
    if (readdirSync(target).length === 0) return null;
  } catch {
    return `${target} exists and is not a folder. Pick another name.`;
  }
  return `${target} already exists and is not empty. Pick another folder name.`;
}

/**
 * The tools the new clone needs that are missing, each with how to get it.
 * @param {(cmd: string, args: string[]) => unknown} [probe]
 */
export function missingTools(probe = (cmd, args) => run(cmd, args, { stdio: "ignore" })) {
  /** @type {string[]} */
  const missing = [];
  const tools = [
    { cmd: "git", fix: "Install git (https://git-scm.com/downloads), then rerun." },
    { cmd: "pnpm", fix: "ExtensionStart uses pnpm: `npm install -g pnpm`, then rerun." },
  ];
  for (const tool of tools) {
    try {
      probe(tool.cmd, ["--version"]);
    } catch {
      missing.push(tool.fix);
    }
  }
  return missing;
}

/**
 * Copy the starter into `folder`, install it, and run its own wizard there
 * with `rest`. Returns the exit code.
 * @param {string} folder as typed
 * @param {string[]} rest the wizard's options, already checked by parseArgs
 * @param {{
 *   cwd?: string,
 *   env?: NodeJS.ProcessEnv,
 *   verbose?: boolean,
 *   say: (line?: string) => void,
 *   task: (text: string, work: () => Promise<unknown>, opts?: { done?: string, failed?: string }) => Promise<unknown>,
 *   printCaptured: (error: unknown) => void,
 * }} deps
 */
export async function startNewExtension(
  folder,
  rest,
  { cwd = process.cwd(), env = process.env, verbose = false, say, task, printCaptured },
) {
  const target = resolve(cwd, folder);
  const problem = targetProblem(target);
  if (problem !== null) {
    console.error(problem);
    return 1;
  }
  const missing = missingTools();
  if (missing.length > 0) {
    for (const line of missing) console.error(line);
    return 1;
  }

  const url = starterUrl(env);
  say(`\nA new extension in ${c.accent(folder)}, from the ExtensionStart starter`);
  try {
    await task(
      "Copying the starter",
      () => runCaptured("git", ["clone", "--quiet", url, target], { inherit: verbose }),
      {
        done: `Starter copied into ${folder}`,
        failed: `Could not copy the starter from ${url}`,
      },
    );
    run("git", ["-C", target, "remote", "rename", "origin", "upstream"], { stdio: "ignore" });
    // Or a plain `git push` would still aim at the starter.
    run("git", ["-C", target, "branch", "--unset-upstream"], { stdio: "ignore" });
    await task(
      "Installing dependencies",
      () => runCaptured("pnpm", ["install", "--frozen-lockfile"], { cwd: target, inherit: verbose }),
      { done: "Dependencies installed", failed: "pnpm install failed" },
    );
  } catch (error) {
    printCaptured(error);
    if (existsSync(target))
      console.error(`\nWhat was copied is in ${folder}; delete the folder before you run this again.`);
    return 1;
  }

  // The new clone's wizard is the authority on its own tree, as when you
  // run `pnpm create extstart` inside a clone.
  let status = 0;
  try {
    run(process.execPath, [join(target, "tooling/create/index.js"), ...rest], { stdio: "inherit", cwd: target, env });
  } catch (error) {
    const code = /** @type {{ status?: number | null }} */ (error).status;
    status = typeof code === "number" ? code : 1;
  }
  say(`\nYour extension is in ${c.accent(folder)}. Next: ${c.accent(`cd ${folder}`)}`);
  if (status !== 0) say(`The wizard stopped. Run ${c.accent("pnpm create extstart")} in that folder to pick up again.`);
  return status;
}
