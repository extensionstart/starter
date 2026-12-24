/**
 * The wizard's command line: one table of options, which both --help and
 * the parser read. Every enumerated value is checked here, so a typo stops
 * the run before any question is asked or any file touched.
 */
import { BILLING_MODELS, FREE } from "./monetization.js";
import { DOCS } from "./next-steps.js";
import { PALETTE_NAME } from "./palettes.js";
import { PAYMENT_PROVIDERS } from "./payments-setup.js";
import { RECIPES } from "./recipes.js";
import { SIGN_IN_POLICIES } from "./site-config.js";

/**
 * @typedef {{
 *   help: boolean, yes: boolean, dryRun: boolean, force: boolean, skipVerify: boolean, withTests: boolean, verbose: boolean,
 *   keepMarkers: boolean, firebase: boolean, firebaseCreate: boolean, supabase: boolean, supabaseCreate: boolean,
 *   paymentsSetup: boolean, update: boolean,
 *   name: string | null, description: string | null, palette: string | null,
 *   sidePanel: string | null, onPage: string | null, backend: string | null,
 *   payments: string | null, billingModel: string | null, recipe: string | null, signIn: string | null,
 *   firebaseProject: string | null, supabaseProject: string | null, supabaseOrg: string | null, supabaseRegion: string | null,
 *   from: string | null,
 * }} Args
 */

/**
 * Every option: the Args key it sets, its flag and short form, the value it
 * takes (none for a switch), the values it accepts when they are a fixed
 * list, and its line in --help.
 * @type {Array<{ key: keyof Args, flag: string, short?: string, value?: string, choices?: string[], help: string }>}
 */
const OPTIONS = [
  { key: "name", flag: "--name", value: '"My Ext"', help: "extension name" },
  { key: "description", flag: "--description", value: '"..."', help: "one-line description" },
  {
    key: "palette",
    flag: "--palette",
    value: "<name>",
    help: "color palette: ember (default), blue, violet, teal, pink, mono, or your own",
  },
  {
    key: "backend",
    flag: "--backend",
    value: "firebase|supabase",
    choices: ["firebase", "supabase"],
    help: "backend stack (default firebase)",
  },
  {
    key: "payments",
    flag: "--payments",
    value: PAYMENT_PROVIDERS.join("|"),
    choices: PAYMENT_PROVIDERS,
    help: "payment provider (default stripe); the others are removed, Stripe always stays",
  },
  {
    key: "billingModel",
    flag: "--billing-model",
    value: "<model>",
    choices: [...Object.keys(BILLING_MODELS), FREE],
    help: `what customers buy: ${Object.keys(BILLING_MODELS).join(", ")}, or ${FREE} (no billing, no paywall, no on-page script)`,
  },
  {
    key: "sidePanel",
    flag: "--side-panel",
    value: "yes|no",
    choices: ["yes", "no"],
    help: "also dock the popup's UI in Chrome's side panel (--yes keeps what the clone has)",
  },
  {
    key: "onPage",
    flag: "--on-page",
    value: "yes|no",
    choices: ["yes", "no"],
    help: "keep the on-page demo: a content script on every https page (--yes keeps what the clone has)",
  },
  {
    key: "signIn",
    flag: "--sign-in",
    value: Object.keys(SIGN_IN_POLICIES).join("|"),
    choices: Object.keys(SIGN_IN_POLICIES),
    help: "the first screen of a signed-out user",
  },
  {
    key: "recipe",
    flag: "--recipe",
    value: "<recipe>",
    choices: Object.keys(RECIPES),
    help: `paywall recipe: ${Object.keys(RECIPES).join(", ")}`,
  },
  { key: "keepMarkers", flag: "--keep-markers", help: "keep the module:* markers, so the wizard can prune again" },
  { key: "firebase", flag: "--firebase", help: "run only the Firebase project step" },
  {
    key: "firebaseProject",
    flag: "--firebase-project",
    value: "<id>",
    help: "the Firebase project a headless run uses",
  },
  { key: "firebaseCreate", flag: "--firebase-create", help: "with --firebase-project: create it" },
  { key: "supabase", flag: "--supabase", help: "run only the Supabase project step" },
  {
    key: "supabaseProject",
    flag: "--supabase-project",
    value: "<ref>",
    help: "the Supabase project a headless run uses",
  },
  { key: "supabaseCreate", flag: "--supabase-create", help: "create a Supabase project in a headless run" },
  { key: "supabaseOrg", flag: "--supabase-org", value: "<slug>", help: "with --supabase-create: the organization" },
  {
    key: "supabaseRegion",
    flag: "--supabase-region",
    value: "<region>",
    help: "with --supabase-create: the region (default us-east-1)",
  },
  { key: "paymentsSetup", flag: "--payments-setup", help: "run only the payments step" },
  { key: "update", flag: "--update", help: "bring the newest release into this project, as one commit" },
  {
    key: "from",
    flag: "--from",
    value: "<version>",
    help: "with --update: the release the project is on (default: the one its files match best)",
  },
  { key: "yes", flag: "--yes", short: "-y", help: "no prompts: the flags, else the defaults" },
  { key: "dryRun", flag: "--dry-run", help: "print the prune plan, change nothing" },
  { key: "force", flag: "--force", help: "run on a dirty git working tree" },
  { key: "skipVerify", flag: "--skip-verify", help: "skip the typecheck after the prune" },
  { key: "withTests", flag: "--with-tests", help: "run the unit tests after the prune too" },
  { key: "verbose", flag: "--verbose", help: "stream every command's output" },
  { key: "help", flag: "--help", short: "-h", help: "this text" },
];

const usage = (/** @type {(typeof OPTIONS)[number]} */ o) =>
  `${[o.flag, o.short].filter(Boolean).join(", ")}${o.value ? ` ${o.value}` : ""}`;
const WIDTH = Math.max(...OPTIONS.map((o) => usage(o).length)) + 2;

export const HELP = [
  "create-extstart: start a new ExtensionStart extension, or configure or update your clone in place",
  "",
  "Usage: create-extstart [folder] [options]",
  "  with a folder: copies the starter into it, then the questions there",
  "  without one:   configures the clone you run it in",
  "",
  ...OPTIONS.map((o) => `  ${usage(o).padEnd(WIDTH)}${o.help}`),
  "",
  `Every option in full: ${DOCS}/reference/cli/`,
  "",
].join("\n");

/**
 * Throws on an unknown option, a missing value, or a value an enumerated
 * option does not take.
 * @param {string[]} argv
 * @returns {Args}
 */
export function parseArgs(argv) {
  const args = /** @type {Args} */ (
    /** @type {unknown} */ (Object.fromEntries(OPTIONS.map((o) => [o.key, o.value ? null : false])))
  );
  for (let i = 0; i < argv.length; i++) {
    const option = OPTIONS.find((o) => o.flag === argv[i] || o.short === argv[i]);
    if (!option) throw new Error(`Unknown option: ${argv[i]} (see --help)`);
    if (!option.value) {
      /** @type {Record<string, unknown>} */ (args)[option.key] = true;
      continue;
    }
    const value = argv[++i];
    if (value === undefined) throw new Error(`Missing value for ${option.flag}`);
    if (option.choices && !option.choices.includes(value)) {
      throw new Error(`Unknown ${option.flag} "${value}". Valid: ${option.choices.join(", ")}`);
    }
    /** @type {Record<string, unknown>} */ (args)[option.key] = value;
  }
  // The palettes are files in the clone, so the questions check the name against them.
  if (args.palette !== null && !PALETTE_NAME.test(args.palette)) {
    throw new Error(`Unknown --palette "${args.palette}": a palette is a file name in packages/ui/palettes/`);
  }
  return args;
}

/**
 * The command line that gives these answers: parseArgs the other way round.
 * An answer that is null, false or missing is left out, and so is one whose
 * flag `takes` refuses.
 * @param {Partial<Args>} answers
 * @param {(flag: string) => boolean} [takes]
 * @returns {string[]}
 */
export function toArgv(answers, takes = () => true) {
  return OPTIONS.flatMap(({ key, flag, value }) => {
    const answer = answers[key];
    if (answer === null || answer === undefined || answer === false || !takes(flag)) return [];
    return value ? [flag, String(answer)] : [flag];
  });
}
