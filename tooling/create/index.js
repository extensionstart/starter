#!/usr/bin/env node
/**
 * create-extstart: configure a clone of the ExtensionStart kit in place.
 * Zero runtime dependencies by design: the clone's copy runs before
 * `pnpm install`.
 *
 * Run inside your clone:   pnpm create extstart
 * Headless (CI / audits):  pnpm create extstart --yes --scope minimal
 *     (or: --name "My Ext" --keep billing,paywall,broadcasts --recipe freemium)
 *
 * Flow: the command line (lib/args.js), the questionnaire
 * (lib/questions.js), the plan, computed in full before anything is
 * written, then committed (lib/apply.js), the Firebase or Supabase project
 * step and the payments step (lib/firebase-setup.js, lib/supabase-setup.js,
 * lib/payments-setup.js; each also runs alone), and the steps still open
 * (lib/next-steps.js). The typecheck runs right after the prune, so a tree
 * that does not build stops nobody's cloud setup and the run ends on it.
 *
 * Output: one line per step (lib/output.js task); the commands behind a
 * step print only when they fail, and --verbose streams them.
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
import { nextSteps, RULES_LATER } from "./lib/next-steps.js";
import { nodeVersionProblem } from "./lib/node-version.js";
import { createOutput, setVerbose, task } from "./lib/output.js";
import { PROVIDER_SPECS, runPaymentsSetup } from "./lib/payments-setup.js";
import { color as c, createPrompter } from "./lib/prompts.js";
import { askQuestions, BACKEND_IDS } from "./lib/questions.js";
import { run } from "./lib/run.js";
import { runSupabaseSetup } from "./lib/supabase-setup.js";
import { formatWritten, runVerify, syncLockfile } from "./lib/verify.js";

const { say, kv, ok, warn, step } = createOutput();

/**
 * The steps that also run alone (`--firebase`, `--supabase`,
 * `--payments-setup`): each writes only config files (utils/firebase.ts,
 * .firebaserc, the gitignored .env files, the public key file), so none
 * needs the questionnaire, the prune, or a clean tree, and each is safe to
 * re-run on a configured clone.
 */
const STANDALONE_STEPS = [
  { flag: "firebase", run: runFirebaseSetup },
  { flag: "supabase", run: runSupabaseSetup },
  { flag: "paymentsSetup", run: runPaymentsSetup },
];

/* ---------------- repo location + safety ---------------- */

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
 * The clone ships its own copy of this wizard (tooling/create), matched to
 * the module layout of that exact kit version. `pnpm create extstart`
 * resolves to the copy published on npm, which can be older than the
 * clone. So a copy running from OUTSIDE the clone hands over to the
 * clone's copy: the clone is authoritative, and a stale npm release can
 * never prune the wrong files. Returns the child's exit code, or null
 * when there is nothing to hand over to.
 * @param {string[]} argv
 */
function handOverToClone(argv) {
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

/* ---------------- the run's parts ---------------- */

/**
 * What the plan keeps and drops. Interactively only what the buyer's
 * answers dropped (the other stack and the kit's own seller modules are no
 * news); a dry run, a headless run and --verbose list every file.
 * @param {string} root
 * @param {{
 *   answers: Awaited<ReturnType<typeof askQuestions>>,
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
    modules.filter((m) => m.removable !== false && m.internal !== true && !BACKEND_IDS.includes(m.id)).map((m) => m.id),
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
 * The project step of the chosen stack, then payments, each offered with
 * Enter as yes. The Firebase step is offered only when the CLI is
 * installed and logged in (otherwise Next says what to install); the
 * Supabase step always (it finds the access token or asks for it).
 * @param {string} root
 * @param {{ prompter: ReturnType<typeof createPrompter>, args: ReturnType<typeof parseArgs>, answers: Awaited<ReturnType<typeof askQuestions>> }} input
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

  // Payments right away, on either stack. On Firebase the step reads the
  // Blaze plan itself (the Firebase step's reading is stale by now: the
  // buyer had the checklist and time in the console) and waits with the
  // upgrade link when the plan is off. On Supabase it reuses the project
  // step's access token.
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

/* ---------------- main ---------------- */

async function main() {
  const argv = process.argv.slice(2);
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
      "This wizard configures an existing ExtensionStart clone in place.\n" +
        "Run it from inside your clone (pnpm-workspace.yaml + apps/extension not found).",
    );
    return 1;
  }
  const standalone = STANDALONE_STEPS.find(
    (s) => args[/** @type {"firebase" | "supabase" | "paymentsSetup"} */ (s.flag)],
  );
  if (standalone) {
    if (args.dryRun) {
      say(
        "--dry-run previews the prune plan only; the Firebase, Supabase and payments steps have none. Nothing changed.",
      );
      return 0;
    }
    const stepPrompter = args.yes ? null : createPrompter();
    try {
      const result = await standalone.run(root, { prompter: stepPrompter, args });
      if ("rules" in result && result.rules === false) warn(RULES_LATER);
      return result.ok ? 0 : 1;
    } finally {
      stepPrompter?.close();
    }
  }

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
    /* ---- 1. questionnaire ---- */
    const answers = await askQuestions(root, { args, prompter, modules });
    const { name, backend, selection, billingKept, signIn, billingModel } = answers;

    /* ---- 2. plan: everything the run writes, computed before anything is
       written. A transform that cannot apply stops here with the tree
       untouched, and --dry-run runs the same check. Interactively just
       keep/drop: the tree is clean (or the buyer passed --force), so git is
       the review and the undo. ---- */
    const plan = buildPlan(root, modules, selection.drop);
    let changes;
    try {
      changes = planApply(root, {
        dropIds: selection.drop,
        plan,
        backend,
        brand: answers.branded ? { name, description: answers.description } : null,
        palette: answers.palette,
        signIn,
        billingModel,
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
    // With --force the dirty-tree guarantee is gone, so ask once.
    if (prompter && args.force && !(await prompter.confirm("\nApply on a dirty tree?", false))) {
      say(c.dim("Aborted, nothing changed."));
      return 1;
    }

    /* ---- 3. apply: every file, then every deletion ---- */
    say("");
    try {
      commitApply(root, changes);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (/** @type {{ partial?: boolean }} */ (error).partial) {
        console.error(`${c.err("Stopped partway:")} ${message}`);
        console.error(
          `Undo what was written: git checkout . && git clean -fd${args.force ? " (this also drops the uncommitted changes you ran it on)" : ""}`,
        );
      } else {
        console.error(`${c.err("Could not write:")} ${message}\nNothing was written.`);
      }
      return 1;
    }
    // The prune changed package.json files (CI installs with a frozen
    // lockfile), and stripped markers can leave lines Prettier would join
    // (CI checks formatting): both are part of tailoring the tree.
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
    // What each answer wrote: listed for a headless or verbose run; a
    // buyer at the terminal gets the warnings (git diff has the rest).
    for (const note of changes.notes) {
      if (note.level !== "ok") warn(note.text);
      else if (listPlan) ok(note.text);
    }
    if (tidy.lockfile === "synced" && listPlan) ok("pnpm-lock.yaml synced with the pruned tree");
    if (tidy.lockfile === "failed")
      warn("pnpm install failed; run it before your first push (CI installs with --frozen-lockfile)");
    if (tidy.format === "failed")
      warn("Prettier failed; run `pnpm format` before your first push (CI checks formatting)");

    /* ---- 4. verify: the pruned tree still typechecks ---- */
    // The checks, the website build and the backend deploy all run from
    // node_modules. Without it they fail in ways that do not say why, so
    // they wait for pnpm install, and Next lists them after it.
    const installed = existsSync(join(root, "node_modules"));
    if (!installed)
      warn(
        "node_modules is missing, so the checks and the cloud steps wait: run pnpm install, then the steps under Next",
      );
    const verified = args.skipVerify || !installed ? { ran: false } : await runVerify(root, { tests: args.withTests });
    say(c.dim("  review: git diff · undo: git checkout ."));

    /* ---- 5. the project step and payments (headless runs name them in Next) ---- */
    const cloud =
      prompter && installed
        ? await runCloudSteps(root, { prompter, args, answers })
        : { firebase: null, supabase: null, payments: null };

    /* ---- 6. next: only the commands still to run (lib/next-steps.js). The
       console checklist stays where the Firebase step printed it. ---- */
    say(`\n${c.bold(`Done. ${name} is configured.`)}\n`);
    say(c.bold("Next"));
    const steps = nextSteps(
      { installed, backend, firebaseCli: answers.firebaseCli, billingKept, provider: answers.provider, ...cloud },
      c,
    );
    steps.forEach((text, i) => step(i + 1, text));
    if (answers.recipe)
      say(c.dim("  Numbers (free uses, trial days, when to ask) live in apps/extension/paywall.config.ts"));
    if (verified.ran && "typecheck" in verified && verified.typecheck === false) {
      say(`\n${c.err("Typecheck failed; inspect the output above before shipping.")}`);
      return 1;
    }
    return 0;
  } finally {
    prompter?.close();
  }
}

main().then(
  (code) => process.exit(code),
  (error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  },
);
