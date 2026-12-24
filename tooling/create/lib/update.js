/**
 * `pnpm create extstart --update`: brings the newest ExtensionStart release
 * into a project the wizard set up earlier, as one commit.
 *
 * The wizard rewrote files at setup, so a release merged as it is collides
 * with lines you never touched. The update compares two setups instead. In
 * a temporary copy of the starter it sets up the release you are on, then
 * the newest one, both with your project's own answers. What differs
 * between the two is what the release changes for you, and only that is
 * merged.
 *
 * Nothing in your project changes before the merge, and a merge that fails
 * is undone. The merge is a `git cherry-pick`, so a line that you and the
 * release both changed is an ordinary git conflict.
 */
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve, sep } from "node:path";
import process from "node:process";

import { APPLY_PATHS, KIT_FIREFOX_ID } from "./apply.js";
import { toArgv } from "./args.js";
import { KEY_FILE } from "./extension-key.js";
import { buildPlan, discoverModules } from "./modules.js";
import { starterUrl } from "./new-project.js";
import { DOCS } from "./next-steps.js";
import { createOutput, isVerbose, printCaptured, task } from "./output.js";
import { paletteFile } from "./palettes.js";
import { color as c } from "./prompts.js";
import { BACKEND_IDS, readAnswers } from "./questions.js";
import { run, runCaptured } from "./run.js";
import { formatTree, lockTree } from "./verify.js";

const { say, ok, warn, step } = createOutput();

/** The starter tags every release `extensionstart-<version>`. */
const TAG = "extensionstart-";
const CHANGELOG = "https://extensionstart.com/changelog/";
const FUNCTIONS = "backend/functions";
const NPM_LOCK = ["install", "--package-lock-only", "--ignore-scripts"];

/**
 * The lockfiles, each with the files it is made from and the command that
 * brings it in line with them.
 */
const LOCKFILES = [
  {
    lockfile: "pnpm-lock.yaml",
    madeFrom: /(^|\/)(package\.json|pnpm-workspace\.yaml)$/,
    settle: (/** @type {string} */ root) => lockTree(root, ["--fix-lockfile"]),
  },
  {
    // Cloud Build installs the functions with npm.
    lockfile: `${FUNCTIONS}/package-lock.json`,
    madeFrom: /^backend\/functions\/package\.json$/,
    settle: (/** @type {string} */ root) =>
      runCaptured("npm", NPM_LOCK, { cwd: join(root, FUNCTIONS), inherit: isVerbose() }),
  },
];

/** Where your manifest, prices, limits and texts live. A release can change a line there that you kept as it came. */
const YOUR_SETTINGS = [
  APPLY_PATHS.wxtConfig,
  APPLY_PATHS.siteConfig,
  APPLY_PATHS.paywallConfig,
  "backend/payments/catalog.mjs",
  "apps/site/src",
];

/**
 * git in `cwd`: what it printed, or an error that says what went wrong.
 * @param {string} cwd
 * @param {...string} args
 * @returns {string}
 */
function git(cwd, ...args) {
  try {
    return run("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 2 ** 26 }).trimEnd();
  } catch (error) {
    const { stdout, stderr } = /** @type {{ stdout?: string, stderr?: string }} */ (error);
    throw new Error(`git ${args[0]} failed: ${stderr || stdout || error}`.trimEnd(), { cause: error });
  }
}

/** The lines git printed, none when it printed nothing. */
const lines = (/** @type {string} */ text) => (text === "" ? [] : text.split("\n"));

/** The files of a commit, each as one line with its hash and its path: two equal lines are the same file. */
const filesOf = (/** @type {string} */ cwd, commit = "HEAD") => lines(git(cwd, "ls-tree", "-r", commit));

/**
 * @param {string} root repo root
 * @param {{ args: import("./args.js").Args }} options
 * @returns {Promise<{ ok: boolean }>} ok: the release is committed, or there is nothing new
 */
export async function runUpdate(root, { args }) {
  const problem = projectProblem(root);
  if (problem !== null) {
    console.error(problem);
    return { ok: false };
  }
  const url = starterUrl();
  const kit = mkdtempSync(join(tmpdir(), "extstart-update-"));
  // Ctrl+C also reaches the step that is running. It fails like any other step, and the update takes everything back.
  process.on("SIGINT", () => {});
  try {
    await task(
      "Getting the releases",
      () => runCaptured("git", ["clone", "--quiet", url, kit], { inherit: isVerbose() }),
      { done: null, failed: `Could not copy the starter from ${url}` },
    );
    const tags = lines(git(kit, "tag", "--list", `${TAG}*`, "--sort=version:refname"));
    const versions = tags.map((tag) => tag.slice(TAG.length));
    const to = versions.at(-1);
    const from = args.from ?? closest(root, kit, versions);
    if (!versions.includes(from)) throw new Error(`There is no release ${from}. Releases: ${versions.join(", ")}`);
    const otherwise = c.dim(`(not on ${from}? add --from <version>)`);
    if (from === to) {
      ok(`Your project is on ExtensionStart ${to}, the newest release ${otherwise}`);
      return { ok: true };
    }
    say(`\nExtensionStart ${from} → ${c.bold(to)} ${otherwise}`);
    const merged = await task(
      "Merging what the release changes for you",
      async () => merge(root, await setUpBoth(root, kit, from, to), `ExtensionStart ${to}`),
      { done: null, failed: "The update stopped, and your project is as it was" },
    );
    return report(root, { from, to }, merged);
  } catch (error) {
    printCaptured(error);
    throw error;
  } finally {
    rmSync(kit, { recursive: true, force: true });
  }
}

/**
 * Why the update cannot start, or null.
 * @param {string} root
 */
function projectProblem(root) {
  let folder;
  try {
    folder = git(root, "rev-parse", "--show-prefix");
  } catch {
    return "The update merges with git, and this project is not in a git repository yet. Commit it to one first.";
  }
  if (folder !== "")
    return `The update needs a git repository of the project's own. Yours is the folder ${folder} of one.`;
  if (cherryPicking(root))
    return "A cherry-pick is open, maybe your last update. Finish it with git cherry-pick --continue, or undo it with git cherry-pick --abort.";
  if (git(root, "status", "--porcelain") !== "")
    return "Uncommitted changes in your working tree. Commit or stash them first, so the update is one commit you can undo.";
  if (!existsSync(join(root, "node_modules/prettier")))
    return "The update formats with your project's Prettier, which is not installed. Run pnpm install, or pnpm add -Dw prettier if you removed it.";
  return null;
}

/** Whether a cherry-pick waits for you. @param {string} root */
const cherryPicking = (root) => existsSync(resolve(root, git(root, "rev-parse", "--git-path", "CHERRY_PICK_HEAD")));

/**
 * The release the project is on: the one it shares the most files with.
 * This needs no common git history, so it also works for a project made
 * from the GitHub template. Of two equals it takes the older one: merging a
 * change you already have does nothing, and missing one would go unnoticed.
 * @param {string} root
 * @param {string} kit
 * @param {string[]} versions oldest first
 */
function closest(root, kit, versions) {
  const yours = new Set(filesOf(root));
  const shared = versions.map((version) => filesOf(kit, TAG + version).filter((file) => yours.has(file)).length);
  return versions[shared.indexOf(Math.max(...shared))];
}

/**
 * The modules you kept. Your module.json files name them. Where you deleted
 * one, your code tells: you still have a file, as the release made it, that
 * the wizard deletes with the module.
 * @param {string} root
 * @param {string} kit the release you are on
 */
function keptModules(root, kit) {
  const named = discoverModules(root).map(({ id }) => id);
  const yours = new Set(filesOf(root));
  const same = filesOf(kit).filter((file) => yours.has(file));
  const paths = same.map((file) => join(kit, file.split("\t")[1] ?? "") + sep);
  const modules = discoverModules(kit);
  const inCode = (/** @type {string} */ id) =>
    buildPlan(kit, modules, [id]).deletions.some((deletion) =>
      paths.some((path) => path.startsWith(deletion.path + sep)),
    );
  return modules.filter(({ id }) => named.includes(id) || inCode(id));
}

/**
 * Both releases, set up like the project: two commits in the project's
 * repository, on no branch, the older one the parent of the newer one.
 * @param {string} root
 * @param {string} kit
 * @param {string} from
 * @param {string} to
 */
async function setUpBoth(root, kit, from, to) {
  git(kit, "checkout", "--quiet", "--force", TAG + from);
  const modules = keptModules(root, kit);
  const answers = readAnswers(root, modules);
  // A question only one of the two releases asks has no answer in your files, so it keeps its default.
  const asked = [from, to].map((version) => git(kit, "show", `${TAG}${version}:tooling/create/lib/args.js`));
  const flags = toArgv(answers, (flag) => asked.every((source) => source.includes(`"${flag}"`)));
  // A project with both backends has never been through the wizard, so it compares the releases as they are.
  const untouched = BACKEND_IDS.every((id) => modules.some((m) => m.id === id));

  const commit = async (/** @type {string} */ version, /** @type {string[]} */ ...parent) => {
    git(kit, "checkout", "--quiet", "--force", TAG + version);
    if (!untouched) await setUp(root, kit, answers.palette, flags);
    git(kit, "add", "--all");
    const tree = git(kit, "write-tree");
    // git fetches only what has a name, and a tag can name a tree. `git tag` itself fails when you sign all your tags.
    git(kit, "update-ref", `refs/tags/set-up-${version}`, tree);
    git(root, "fetch", "--quiet", "--no-tags", kit, `set-up-${version}`);
    return git(root, "commit-tree", tree, ...parent, "-m", `ExtensionStart ${version}`);
  };
  const base = await commit(from);
  return { base, next: await commit(to, "-p", base) };
}

/**
 * Set up the release in `kit` like the project: its own wizard with your
 * answers, then the formatting and the lockfile your setup ended with.
 * @param {string} root
 * @param {string} kit
 * @param {string | null} palette
 * @param {string[]} flags
 */
async function setUp(root, kit, palette, flags) {
  // The wizard gives a new project a Firefox id of its own. With yours in place first, it leaves the id alone.
  const config = join(kit, APPLY_PATHS.wxtConfig);
  const id = /\bid: "[^"]*"/.exec(readFileSync(join(root, APPLY_PATHS.wxtConfig), "utf8"))?.[0] ?? 'id: ""';
  const source = readFileSync(config, "utf8");
  writeFileSync(
    config,
    source.replace(`id: "${KIT_FIREFOX_ID}"`, () => id),
  );
  // A palette of your own is not in the release.
  const css = palette === null ? null : paletteFile(palette);
  if (css !== null && !existsSync(join(kit, css))) copyFileSync(join(root, css), join(kit, css));

  const wizard = [join(kit, "tooling/create/index.js"), "--yes", "--force", "--skip-verify", ...flags];
  await runCaptured(process.execPath, wizard, { cwd: kit, inherit: isVerbose() });
  // Your .env and your extension key stay out of the merge.
  for (const file of [APPLY_PATHS.env, KEY_FILE]) rmSync(join(kit, file), { force: true });

  const restyled = copyStyle(root, kit);
  git(kit, "add", "--all");
  const written = lines(git(kit, "diff", "--cached", "--name-only", "--diff-filter=d"));
  await formatTree(root, kit, restyled ? ["."] : written);
  await lockTree(kit);
}

/**
 * Give the release your formatting settings, the "prettier" key of
 * package.json: with a style of your own, every line would differ. A plugin
 * or a shared config stays out, because the temporary copy has no
 * node_modules.
 * @param {string} root
 * @param {string} kit
 * @returns {boolean} whether your settings are not the release's
 */
function copyStyle(root, kit) {
  const [yours, release] = [root, kit].map((dir) => JSON.parse(readFileSync(join(dir, "package.json"), "utf8")));
  if (typeof yours.prettier !== "object") return false;
  const prettier = { ...yours.prettier, plugins: undefined };
  if (JSON.stringify(prettier) === JSON.stringify(release.prettier)) return false;
  writeFileSync(join(kit, "package.json"), `${JSON.stringify({ ...release, prettier }, null, 2)}\n`);
  return true;
}

/**
 * Merge the difference between the two setups into the project. Without a
 * conflict it is committed. With one, the cherry-pick stays open, and git
 * asks you only about what you and the release both changed. A step that
 * fails takes everything back.
 * @param {string} root
 * @param {{ base: string, next: string }} setups
 * @param {string} title names the release in a conflict
 * @returns {Promise<{ before: string, conflicts: Unmerged[], deleted: string[] }>}
 */
async function merge(root, { base, next }, title) {
  const before = git(root, "rev-parse", "HEAD");
  const changed = lines(git(root, "diff", "--no-renames", "--name-only", "--diff-filter=d", base, next));
  // git replaces a file it ignores without a word.
  const tracked = new Set(lines(git(root, "ls-files")));
  const ignored = changed.filter((file) => !tracked.has(file) && existsSync(join(root, file)));
  if (ignored.length > 0)
    throw new Error(
      `The release changes files that you have but keep out of git. Move yours away first, and back afterwards: ${ignored.join(" ")}`,
    );

  // Unlike --hard, this keeps what you saved in another file while the update ran. It refuses a file with a new time,
  // even when nothing in it changed, and `git status` settles that.
  const undo = () => {
    git(root, "status");
    git(root, "reset", "--quiet", "--merge", before);
  };
  try {
    let open = false;
    try {
      git(root, "cherry-pick", next);
    } catch (error) {
      // git keeps the cherry-pick open when it needs an answer, and only then.
      open = cherryPicking(root);
      if (!open) throw error;
    }
    const deleted = keepDeleted(root, base, before);
    mergePackages(root, title);
    for (const { lockfile, madeFrom, settle } of LOCKFILES) {
      // git merges a lockfile line by line, which can lose a package your libraries need. One that is all yours, or
      // all the release's, is fine. One made from a file with a conflict waits until you have fixed that.
      const mixed = [before, next].every((side) => git(root, "diff", "--name-only", side, "--", lockfile) !== "");
      if (!mixed || unmerged(root).some(({ file }) => madeFrom.test(file))) continue;
      try {
        await settle(root);
      } finally {
        // Also when it stopped halfway: the reset refuses a file with changes git has not seen.
        git(root, "add", lockfile);
      }
    }
    const conflicts = unmerged(root);
    if (conflicts.length === 0) {
      if (git(root, "diff", "--cached", "--name-only", before) === "") undo();
      else git(root, "commit", "--quiet", "--no-verify", ...(open ? [] : ["--amend"]), "-C", next);
    }
    return { before, conflicts, deleted };
  } catch (error) {
    undo();
    throw error;
  }
}

/** @typedef {{ state: string, file: string }} Unmerged state: git's letters for what you did, then what the release did */

/**
 * The files git left unmerged.
 * @param {string} root
 * @returns {Unmerged[]}
 */
const unmerged = (root) =>
  lines(git(root, "status", "--porcelain"))
    .map((line) => ({ state: line.slice(0, 2), file: line.slice(3) }))
    .filter(({ state }) => state.includes("U") || state === "AA" || state === "DD");

/**
 * What you deleted stays deleted: a file the release changed, which git
 * asks about, and a new file in a folder you deleted, which git brings back.
 * @param {string} root
 * @param {string} base the release you were on
 * @param {string} before your project before the merge
 * @returns {string[]} the files that stay out
 */
function keepDeleted(root, base, before) {
  const has = (/** @type {string} */ commit, /** @type {string} */ path) =>
    git(root, "ls-tree", "--name-only", commit, path) !== "";
  const folderDeleted = (/** @type {string} */ file) => {
    let folder = dirname(file);
    // The release can add the folder too: look at the nearest one you had.
    while (folder !== "." && !has(base, folder)) folder = dirname(folder);
    return folder !== "." && !has(before, folder);
  };
  const changed = unmerged(root).filter(({ state }) => state === "DU");
  const added = lines(git(root, "diff", "--cached", "--name-only", "--diff-filter=A", before));
  const files = [...changed.map(({ file }) => file), ...added.filter(folderDeleted)];
  if (files.length > 0) git(root, "rm", "--quiet", "--force", "--", ...files);
  return files;
}

/**
 * Merge the package.json and package-lock.json files git could not. git
 * compares neighboring lines, and a library you added sits right beside the
 * ones the release updated. Only an entry you both changed stays a conflict.
 * @param {string} root
 * @param {string} title names the release in a conflict
 */
function mergePackages(root, title) {
  for (const { state, file } of unmerged(root)) {
    if (state !== "UU" || !/^package(-lock)?\.json$/.test(basename(file))) continue;
    const [base, yours, next] = [1, 2, 3].map((stage) => JSON.parse(git(root, "show", `:${stage}:${file}`)));
    // One text with your side of every conflict, and one with the release's: an entry is a line, so they line up.
    // npm checks its lockfile against package.json afterwards, so there the release's side is enough.
    const [mine = [], theirs = []] = (basename(file) === "package.json" ? [0, 1] : [1, 1]).map((side) =>
      JSON.stringify(
        mergeJson(base, yours, next, (...both) => both[side]),
        null,
        2,
      ).split("\n"),
    );
    if (mine.length !== theirs.length) continue;
    const text = mine.flatMap((line, i) =>
      line === theirs[i] ? line : ["<<<<<<< HEAD", line, "=======", theirs[i], `>>>>>>> ${title}`],
    );
    writeFileSync(join(root, file), `${text.join("\n")}\n`);
    if (text.length === mine.length) git(root, "add", "--", file);
  }
}

/**
 * A three-way merge of two JSON values, entry by entry.
 * @param {any} base
 * @param {any} yours
 * @param {any} next
 * @param {(yours: any, next: any) => any} both decides an entry that has a new value on both sides
 * @returns {any} undefined for an entry that goes
 */
function mergeJson(base, yours, next, both) {
  const same = (/** @type {any} */ a, /** @type {any} */ b) => JSON.stringify(a) === JSON.stringify(b);
  if (same(base, yours)) return next;
  // When one of you removed the entry and the other changed it, yours counts.
  if (same(base, next) || same(yours, next) || yours === undefined || next === undefined) return yours;
  if ([base, yours, next].some((value) => typeof value !== "object" || Array.isArray(value))) return both(yours, next);
  const keys = Object.keys(yours);
  // A new entry goes where the release has it.
  Object.keys(next).forEach((key, i, order) => {
    if (!keys.includes(key)) keys.splice(keys.indexOf(order[i - 1] ?? "") + 1, 0, key);
  });
  return Object.fromEntries(keys.map((key) => [key, mergeJson(base[key], yours[key], next[key], both)]));
}

/**
 * What happened, and what is left for you to do.
 * @param {string} root
 * @param {{ from: string, to: string }} versions
 * @param {Awaited<ReturnType<typeof merge>>} merged
 */
function report(root, { from, to }, { before, conflicts, deleted }) {
  const changed = (/** @type {string[]} */ ...paths) => git(root, "diff", "--name-only", before, "--", ...paths) !== "";
  if (!changed()) {
    ok(`Your project already has everything in ExtensionStart ${to}`);
    return { ok: true };
  }
  const steps = [];
  if (conflicts.length === 0) {
    ok(`ExtensionStart ${to} is in your project, as one commit`);
    steps.push("pnpm install && pnpm format");
  } else {
    warn(`ExtensionStart ${to} is in, except where you and the release changed the same lines`);
    const toFix = conflicts
      .filter(({ file }) => !LOCKFILES.some(({ lockfile }) => lockfile === file))
      .map(({ state, file }) => `\n       ${file}${state === "UD" ? " (the release deleted it)" : ""}`);
    steps.push(`Fix these files:${toFix.join("")}`, "pnpm install --fix-lockfile && pnpm format");
    if (conflicts.some(({ file }) => file === `${FUNCTIONS}/package.json`))
      steps.push(`npm --prefix ${FUNCTIONS} ${NPM_LOCK.join(" ")}`);
    steps.push("git add -u && git cherry-pick --continue");
  }
  const settings = YOUR_SETTINGS.filter((path) => changed(path));
  if (settings.length > 0)
    steps.push(`Look at what changed in your manifest, prices, limits and texts: git show -- ${settings.join(" ")}`);
  steps.push(
    "pnpm typecheck && pnpm lint && pnpm test && pnpm e2e",
    `Read what each release after ${from} asks you to do: ${CHANGELOG}`,
  );

  if (deleted.length > 0) say(c.dim(`    You deleted these, so they stay out: ${deleted.join(", ")}`));
  say(`\n${c.bold("Next")}`);
  steps.forEach((text, i) => step(i + 1, text));
  const undo = conflicts.length === 0 ? "git reset --keep HEAD~1" : "git cherry-pick --abort";
  say(c.dim(`  To undo the update: ${undo} · ${DOCS}/guides/updates/`));
  return { ok: conflicts.length === 0 };
}
