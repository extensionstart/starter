#!/usr/bin/env node
/**
 * create-extstart: starts a new extension from the ExtensionStart starter,
 * configures a clone of it in place, or updates one. It has no runtime
 * dependencies, because the clone's copy runs before `pnpm install`.
 *
 *   pnpm create extstart my-extension                    (copies the starter into my-extension, then the questions)
 *   pnpm create extstart                                 (inside your clone)
 *   pnpm create extstart --yes --side-panel no           (headless: CI, audits)
 *   pnpm create extstart --update                        (inside your clone: the newest release, as one commit)
 *
 * A full run: the questions, the plan (computed in full before anything is
 * written), the write, the typecheck, the Firebase or Supabase project step
 * and the payments step, then the commands still to run. Each step prints
 * one line; a command's own output shows only when it fails, and --verbose
 * streams it.
 */
import { existsSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { commitApply, planApply } from "./lib/apply.js";
import { HELP, parseArgs } from "./lib/args.js";
import { runFirebaseSetup } from "./lib/firebase-setup.js";
import { buildPlan, discoverModules } from "./lib/modules.js";
import { BILLING_MODELS } from "./lib/monetization.js";
import { folderArg, startNewExtension } from "./lib/new-project.js";
import { nextSteps, RULES_LATER } from "./lib/next-steps.js";
import { nodeVersionProblem } from "./lib/node-version.js";
import { createOutput, printCaptured, setVerbose, task } from "./lib/output.js";
import { PROVIDER_SPECS, runPaymentsSetup } from "./lib/payments-setup.js";
import { placeholdersLeft } from "./lib/placeholders.js";
import { color as c, createPrompter } from "./lib/prompts.js";
import { askQuestions, BACKEND_IDS } from "./lib/questions.js";
import { run } from "./lib/run.js";
import { runSupabaseSetup } from "./lib/supabase-setup.js";
import { runUpdate } from "./lib/update.js";
import { formatWritten, runVerify, syncLockfile } from "./lib/verify.js";

const { say, kv, ok, warn, step } = createOutput();

/**
 * The runs without the questions and the prune. The three setup steps write
 * only config files (the Firebase config, .firebaserc, the .env files, the
 * public key), so none needs a clean tree, and each is safe to rerun on a
 * configured clone. The update makes one commit, and checks the tree itself.
 */
const STANDALONE_STEPS = [
  { flag: "firebase", run: runFirebaseSetup },
  { flag: "supabase", run: runSupabaseSetup },
  { flag: "paymentsSetup", run: runPaymentsSetup },
  { flag: "update", run: runUpdate },
];

/**
 * @typedef {ReturnType<typeof parseArgs>} Args
 * @typedef {Awaited<ReturnType<typeof askQuestions>>} Answers
 * @typedef {ReturnType<typeof createPrompter>} Prompter
 */

async function main() {
  const argv = process.argv.slice(2);
  const start = folderArg(argv);
  if (start !== null) return newExtension(start.folder, start.rest);
  const handedOver = handOverToClone(argv);
  if (handedOver !== null) return handedOver;

  const args = parseArgs(argv);
  setVerbose(args.verbose);
  if (args.help) {
    console.log(HELP);
    return 0;
  }
  const nodeProblem = nodeVersionProblem();
  if (nodeProblem !== null) {
    console.error(nodeProblem);
    return 1;
  }
  const root = findRoot(process.cwd());
  if (!root) {
    console.error(
      "Start a new extension with `pnpm create extstart my-extension`: it copies the starter into my-extension\n" +
        "and asks the setup questions there. To configure a clone you already have, run it inside the clone.",
    );
    return 1;
  }

  const standalone = STANDALONE_STEPS.find(
    (s) => args[/** @type {"firebase" | "supabase" | "paymentsSetup" | "update"} */ (s.flag)],
  );
  if (standalone) return runStandalone(root, standalone, args);

  if (!args.dryRun && !args.force && gitDirty(root)) {
    console.error(
      `${c.err("Uncommitted changes in your working tree.")} The wizard deletes and rewrites files;\n` +
        "commit or stash first so the result is one git diff. (--force overrides.)",
    );
    return 1;
  }

  const modules = discoverModules(root);
  const prompter = args.yes ? null : createPrompter();
  try {
    return await configure(root, { args, prompter, modules });
  } finally {
    prompter?.close();
  }
}

/**
 * `pnpm create extstart <folder> [options]`: the options are checked before
 * anything is copied, so a typo stops the run with nothing on disk.
 * @param {string} folder
 * @param {string[]} rest
 */
async function newExtension(folder, rest) {
  let args;
  try {
    args = parseArgs(rest);
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    return 1;
  }
  setVerbose(args.verbose);
  if (args.help) {
    console.log(HELP);
    return 0;
  }
  const nodeProblem = nodeVersionProblem();
  if (nodeProblem !== null) {
    console.error(nodeProblem);
    return 1;
  }
  if (args.update) {
    console.error(`Run the update inside the project: cd ${folder}, then pnpm create extstart --update`);
    return 1;
  }
  const clone = findRoot(process.cwd());
  if (clone) {
    console.error(
      `You are inside a clone already (${clone}).\n` +
        "Run `pnpm create extstart` with no folder name to configure it, or run it outside the clone to start a new extension.",
    );
    return 1;
  }
  return startNewExtension(folder, rest, { verbose: args.verbose, say, task, printCaptured });
}

/**
 * The full run on a clone: questions, plan, write, typecheck, cloud steps,
 * and the commands still to run. Returns the exit code.
 * @param {string} root
 * @param {{ args: Args, prompter: Prompter | null, modules: any[] }} input
 */
async function configure(root, { args, prompter, modules }) {
  const answers = await askQuestions(root, { args, prompter, modules });

  // Everything the run writes is computed before anything is written, so a
  // transform that cannot apply stops here with the tree untouched. A dry
  // run makes the same check.
  const plan = buildPlan(root, modules, answers.selection.drop);
  let changes;
  try {
    changes = planApply(root, {
      dropIds: answers.selection.drop,
      plan,
      backend: answers.backend,
      brand: answers.branded ? { name: answers.name, description: answers.description } : null,
      palette: answers.palette,
      signIn: answers.signIn,
      billingModel: answers.billingModel,
      recipe: answers.recipe,
      provider: answers.providerChanged ? answers.provider : null,
      keepMarkers: args.keepMarkers,
    });
  } catch (error) {
    console.error(`\n${c.err("The plan cannot be applied:")} ${error instanceof Error ? error.message : error}`);
    console.error("Nothing was written.");
    return 1;
  }
  const listPlan = args.dryRun || !prompter || args.verbose;
  printPlan(root, { answers, modules, plan, changes, listPlan, keepMarkers: args.keepMarkers });
  if (args.dryRun) {
    say(c.dim("\n--dry-run: nothing changed."));
    return 0;
  }
  // A clean tree makes git the review and the undo. --force gives that up, so ask once.
  if (prompter && args.force && !(await prompter.confirm("\nApply on a dirty tree?", false))) {
    say(c.dim("Aborted, nothing changed."));
    return 1;
  }

  say("");
  if (!writeChanges(root, changes, args.force)) return 1;
  await tidyTree(root, { plan, changes, listPlan });

  // The checks, the website build and the deploys all run from node_modules
  // and fail without saying why when it is missing, so they wait for
  // `pnpm install` and Next lists them.
  const installed = existsSync(join(root, "node_modules"));
  if (!installed)
    warn(
      "node_modules is missing, so the checks and the cloud steps wait: run pnpm install, then the steps under Next",
    );
  const verified = args.skipVerify || !installed ? null : await runVerify(root, { tests: args.withTests });
  say(c.dim("  review: git diff · undo: git checkout ."));

  // A headless run leaves the cloud steps to Next.
  const cloud =
    prompter && installed
      ? await runCloudSteps(root, { prompter, args, answers })
      : { firebase: null, supabase: null, payments: null };

  // The console checklist stays where the Firebase step printed it.
  say(`\n${c.bold(`Done. ${answers.name} is configured.`)}\n`);
  say(c.bold("Next"));
  const steps = nextSteps(
    {
      installed,
      backend: answers.backend,
      firebaseCli: answers.firebaseCli,
      billingKept: answers.billingKept,
      provider: answers.provider,
      placeholders: placeholdersLeft(root),
      ...cloud,
    },
    c,
  );
  steps.forEach((text, i) => step(i + 1, text));
  if (answers.recipe)
    say(c.dim("  Numbers (free uses, trial days, when to ask) live in apps/extension/paywall.config.ts"));

  const failed = [
    ...(verified?.typecheck === false ? ["Typecheck"] : []),
    ...(verified?.tests === false ? ["Unit tests"] : []),
  ];
  if (failed.length > 0) {
    say(`\n${c.err(`${failed.join(" and ")} failed; inspect the output above before shipping.`)}`);
    return 1;
  }
  return 0;
}

/**
 * A step run on its own (`--firebase`, `--supabase`, `--payments-setup`, `--update`).
 * @param {string} root
 * @param {(typeof STANDALONE_STEPS)[number]} standalone
 * @param {Args} args
 */
async function runStandalone(root, standalone, args) {
  if (args.dryRun) {
    say(
      "--dry-run previews the prune plan only; the Firebase, Supabase, payments and update steps have none. Nothing changed.",
    );
    return 0;
  }
  const prompter = args.yes ? null : createPrompter();
  try {
    const result = await standalone.run(root, { prompter, args });
    if ("rules" in result && result.rules === false) warn(RULES_LATER);
    return result.ok ? 0 : 1;
  } finally {
    prompter?.close();
  }
}

/** @param {string} from */
function findRoot(from) {
  let dir = resolve(from);
  for (;;) {
    if (existsSync(join(dir, "pnpm-workspace.yaml")) && existsSync(join(dir, "apps/extension"))) return dir;
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

/** @param {string} root */
function gitDirty(root) {
  try {
    return (
      run("git", ["status", "--porcelain"], {
        cwd: root,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      }).trim() !== ""
    );
  } catch {
    return false; // not a git repo, or no git: nothing to protect
  }
}

/**
 * `pnpm create extstart` runs the copy published on npm, which can be older
 * than the clone. The clone's own copy (tooling/create) matches its module
 * layout, so a copy running from outside the clone hands over to it and a
 * stale release never prunes the wrong files. An update is the exception:
 * the clone's copy can be older than the command. Returns the child's exit
 * code, or null when there is nothing to hand over to.
 * @param {string[]} argv
 */
function handOverToClone(argv) {
  if (argv.includes("--update")) return null;
  const root = findRoot(process.cwd());
  if (!root) return null;
  const thisFile = resolve(fileURLToPath(import.meta.url));
  const cloneWizard = resolve(root, "tooling/create/index.js");
  if (thisFile === cloneWizard || !existsSync(cloneWizard)) return null;
  if (findRoot(dirname(thisFile)) === root) return null;
  try {
    run(process.execPath, [cloneWizard, ...argv], { stdio: "inherit", cwd: process.cwd() });
    return 0;
  } catch (error) {
    const status = /** @type {{ status?: number | null }} */ (error).status;
    return typeof status === "number" ? status : 1;
  }
}

/**
 * What the plan keeps and drops. At the terminal only the modules the
 * answers dropped (the other stack and the seller modules are no news); a
 * dry run, a headless run and --verbose list every file.
 * @param {string} root
 * @param {{
 *   answers: Answers,
 *   modules: any[],
 *   plan: ReturnType<typeof buildPlan>,
 *   changes: ReturnType<typeof planApply>,
 *   listPlan: boolean,
 *   keepMarkers: boolean,
 * }} input
 */
function printPlan(root, { answers, modules, plan, changes, listPlan, keepMarkers }) {
  const rel = (/** @type {string} */ p) => relative(root, p);
  const { selection, billingModel } = answers;
  const offered = new Set(
    modules
      .filter(
        (m) => m.removable !== false && m.internal !== true && m.starterOnly !== true && !BACKEND_IDS.includes(m.id),
      )
      .map((m) => m.id),
  );
  const dropped = listPlan ? selection.drop : selection.drop.filter((id) => offered.has(id));
  if (listPlan || dropped.length > 0) say("");
  if (listPlan) kv("keep", selection.keep.join(", "));
  if (listPlan || dropped.length > 0) kv("drop", dropped.length > 0 ? dropped.join(", ") : c.dim("nothing"));
  if (!listPlan) return;
  if (answers.branded) kv("brand", `site.config.ts → "${answers.name}"`);
  if (answers.palette) kv("palette", answers.palette);
  for (const d of plan.deletions) kv("delete", `${rel(d.path)}${d.isDir ? "/" : ""}`);
  for (const w of changes.writes)
    kv(w.reason === "new" ? "new" : "edit", `${rel(w.path)}${w.reason === "new" ? "" : ` ${c.dim(`(${w.reason})`)}`}`);
  if (plan.backendSkipped.length > 0)
    kv("backend", `stays, self-contained function: ${c.dim(plan.backendSkipped.join(", "))}`);
  if (plan.depRemovals.length > 0) kv("deps", `− ${plan.depRemovals.join(", ")}`);
  if (plan.permissionRemovals.length > 0) kv("perms", `− ${plan.permissionRemovals.join(", ")}`);
  if (plan.envRemovals.length > 0) kv("env", `− ${plan.envRemovals.join(", ")}`);
  if (billingModel) {
    const keys = BILLING_MODELS[/** @type {keyof typeof BILLING_MODELS} */ (billingModel)].plans.map(
      (p) => p.lookupKey,
    );
    kv("plans", `${billingModel} ${c.dim(`(${keys.join(", ")})`)}`);
  }
  if (answers.signIn) kv("sign-in", answers.signIn);
  if (answers.provider) kv("payments", answers.provider);
  if (answers.recipe) kv("recipe", answers.recipe);
  kv("markers", keepMarkers ? "kept (--keep-markers)" : "stripped from kept files (--keep-markers keeps them)");
}

/**
 * Write the plan: every file, then every deletion. Returns false after
 * saying what failed and, when part of it was written, how to undo that.
 * @param {string} root
 * @param {ReturnType<typeof planApply>} changes
 * @param {boolean} force the run started on a dirty tree
 */
function writeChanges(root, changes, force) {
  try {
    commitApply(root, changes);
    return true;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (/** @type {{ partial?: boolean }} */ (error).partial) {
      console.error(`${c.err("Stopped partway:")} ${message}`);
      console.error(
        `Undo what was written: git checkout . && git clean -fd${force ? " (this also drops the uncommitted changes you ran it on)" : ""}`,
      );
    } else {
      console.error(`${c.err("Could not write:")} ${message}\nNothing was written.`);
    }
    return false;
  }
}

/**
 * The prune edits package.json files, and a stripped marker can leave lines
 * Prettier lays out differently. CI installs with a frozen lockfile and
 * checks formatting, so the lockfile is synced and the written files
 * formatted as part of the run.
 * @param {string} root
 * @param {{ plan: ReturnType<typeof buildPlan>, changes: ReturnType<typeof planApply>, listPlan: boolean }} input
 */
async function tidyTree(root, { plan, changes, listPlan }) {
  const removed = plan.deletions.length;
  const tidy = await task(
    "Tailoring the kit to your answers",
    async () => ({
      lockfile: removed > 0 || plan.depRemovals.length > 0 ? await syncLockfile(root) : "skipped",
      format: await formatWritten(
        root,
        changes.writes.map((write) => write.path),
      ),
    }),
    { done: `Kit tailored to your answers${removed > 0 ? ` (${removed} files removed)` : ""}` },
  );
  // A headless or verbose run lists what each answer wrote. At the terminal
  // only the warnings show, and git diff has the rest.
  for (const note of changes.notes) {
    if (note.level !== "ok") warn(note.text);
    else if (listPlan) ok(note.text);
  }
  if (tidy.lockfile === "synced" && listPlan) ok("pnpm-lock.yaml synced with the pruned tree");
  if (tidy.lockfile === "failed")
    warn("pnpm install failed; run it before your first push (CI installs with --frozen-lockfile)");
  if (tidy.format === "failed")
    warn("Prettier failed; run `pnpm format` before your first push (CI checks formatting)");
}

/**
 * The chosen stack's project step, then payments, each offered with Enter
 * as yes. The Firebase step is offered only when its CLI is installed and
 * logged in; otherwise Next says what to install. The Supabase step is
 * always offered: it finds the access token or asks for it.
 * @param {string} root
 * @param {{ prompter: Prompter, args: Args, answers: Answers }} input
 */
async function runCloudSteps(root, { prompter, args, answers }) {
  const { backend, billingKept, provider } = answers;
  const fb = answers.firebaseCli;
  let firebase = null;
  let supabase = null;
  if (backend === "firebase" && fb?.installed && fb.email !== null) {
    const hint = c.dim(`as ${fb.email}; reruns any time with --firebase`);
    if (await prompter.confirm(`\nCreate the Firebase project now? ${hint}`, true))
      firebase = await runFirebaseSetup(root, { prompter, args });
  }
  if (backend === "supabase") {
    const hint = c.dim(
      `${answers.supabaseToken?.found ? "token found" : "asks for your access token"}; reruns any time with --supabase`,
    );
    if (await prompter.confirm(`\nCreate the Supabase project now? ${hint}`, true))
      supabase = await runSupabaseSetup(root, { prompter, args });
  }

  // On Firebase the payments step reads the Blaze plan itself (you may
  // have upgraded while working through the checklist) and waits with the
  // upgrade link when it is off. On Supabase it reuses the project step's
  // access token.
  let payments = null;
  const project = backend === "supabase" ? supabase?.ok && supabase.ref : firebase?.ok && firebase.projectId;
  if (billingKept && project && provider) {
    const spec = PROVIDER_SPECS[/** @type {keyof typeof PROVIDER_SPECS} */ (provider)];
    const hint = c.dim(`needs your ${spec.keyLabel}; No keeps it one command for later`);
    if (await prompter.confirm(`\nSet up payments with ${provider} now? ${hint}`, true)) {
      payments = await runPaymentsSetup(root, {
        prompter,
        args: { ...args, payments: provider },
        supabaseToken: supabase?.token ?? null,
        // The Firebase step just deployed the website and the hosted pages.
        hostingDeployed: firebase?.hosting === true,
      });
    }
  }
  return { firebase, supabase, payments };
}

main().then(
  (code) => process.exit(code),
  (error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  },
);
