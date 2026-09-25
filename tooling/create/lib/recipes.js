/**
 * Paywall recipe picker: rewrites apps/extension/paywall.config.ts. Pure
 * string transforms (unit tested in test/recipes.test.js); the wizard
 * reads/writes the file.
 *
 * A recipe is the same three-section config with the sections filled in:
 * `trial` and `prompt` are single-line values in the config file (keep them
 * on one line: the wizard swaps whole lines), `paidOnly` is added or
 * removed, and the two demo features ("your-free-action", "premium-demo")
 * take the values the recipe is about, each with a comment that says what
 * that value does (so a switched config never reads "10 free uses" next to
 * a daily allowance).
 */

const TRIAL = "{ days: 14, notice: 3 }";
// The payments step copies a card trial's days to the backend
// (BILLING_TRIAL_DAYS): the server enforces it, the config only times the UI.
const CARD_TRIAL = "{ days: 7, card: true }";
const LIFETIME_ALLOWANCE = '{ free: 10, per: "ever" }';
const PRO_NOTE = "Pro only: the wall appears on click";

export const RECIPES = {
  freemium: {
    hint: "free allowance on the core action, Pro extras locked",
    trial: "false",
    prompt: "false",
    paidOnly: false,
    demoFree: LIFETIME_ALLOWANCE,
    demoFreeNote: "10 free uses, then the wall",
    demoPro: '"pro"',
    demoProNote: PRO_NOTE,
  },
  "free-trial": {
    hint: "a no-card Pro trial (14 days by default), then freemium",
    trial: TRIAL,
    prompt: "false",
    paidOnly: false,
    demoFree: LIFETIME_ALLOWANCE,
    demoFreeNote: "10 free uses after the trial, then the wall",
    demoPro: '"pro"',
    demoProNote: PRO_NOTE,
  },
  "daily-limit": {
    hint: "a free allowance per day, unlimited on Pro",
    trial: "false",
    prompt: "false",
    paidOnly: false,
    demoFree: '{ free: 5, per: "day" }',
    demoFreeNote: "5 free uses a day, then the wall until midnight",
    demoPro: '"pro"',
    demoProNote: PRO_NOTE,
  },
  credits: {
    hint: "server-metered credits: monthly allowance plus packs",
    trial: "false",
    prompt: "false",
    paidOnly: false,
    demoFree: '"free"',
    demoFreeNote: "free on every plan",
    demoPro: "{ credits: 1 }",
    demoProNote: "1 credit per use, consumed on the server",
  },
  "paid-only": {
    hint: "no free plan, card trial at checkout, disclosed in the listing",
    trial: CARD_TRIAL,
    prompt: '"first-run"',
    paidOnly: true,
    demoFree: '"pro"',
    demoFreeNote: "Pro only: there is no free plan",
    demoPro: '"pro"',
    demoProNote: PRO_NOTE,
  },
  manual: {
    hint: "core free, Pro locked, walls only on a locked click",
    trial: "false",
    prompt: "false",
    paidOnly: false,
    demoFree: '"free"',
    demoFreeNote: "free on every plan",
    demoPro: '"pro"',
    demoProNote: PRO_NOTE,
  },
};

/** The listing sentence a paid-only product must carry (CWS "Accepting Payment" policy). */
export const PAID_DISCLOSURE =
  "This extension requires a paid subscription after the free trial. Core features are not available on a free plan.";

/**
 * Best-effort read of the recipe a config file currently expresses; null
 * when it matches none of the named ones (a mixed or hand-edited config).
 * @param {string} source content of apps/extension/paywall.config.ts
 */
export function detectRecipe(source) {
  const trial = /^\s*trial:\s*(.+?),\s*(?:\/\/.*)?$/m.exec(source)?.[1]?.trim() ?? null;
  const prompt = /^\s*prompt:\s*(.+?),\s*(?:\/\/.*)?$/m.exec(source)?.[1]?.trim() ?? null;
  const paidOnly = /^\s*paidOnly:\s*true,/m.test(source);
  const demoFree = /"your-free-action":\s*(.+?),\s*(?:\/\/.*)?$/m.exec(source)?.[1]?.trim() ?? null;
  const demoPro = /"premium-demo":\s*(.+?),\s*(?:\/\/.*)?$/m.exec(source)?.[1]?.trim() ?? null;
  for (const [name, recipe] of Object.entries(RECIPES)) {
    if (
      recipe.trial === trial &&
      recipe.prompt === prompt &&
      recipe.paidOnly === paidOnly &&
      (demoFree === null || recipe.demoFree === demoFree) &&
      (demoPro === null || recipe.demoPro === demoPro)
    ) {
      return name;
    }
  }
  return null;
}

/**
 * Rewrite paywall.config.ts to the chosen recipe.
 * @param {string} source content of apps/extension/paywall.config.ts
 * @param {string} name key of RECIPES
 * @returns {{ output: string, changed: boolean, previous: string | null, missing: string[] }}
 *   missing: the demo features with no one-line entry to rewrite (renamed
 *   or removed): the buyer's own features keep their values, and the
 *   wizard says so
 */
export function applyRecipe(source, name) {
  const recipe = RECIPES[name];
  if (!recipe) {
    throw new Error(`Unknown recipe "${name}". Available: ${Object.keys(RECIPES).join(", ")}`);
  }
  if (!/^\s*trial:\s*.+,\s*(?:\/\/.*)?$/m.test(source) || !/^\s*prompt:\s*.+,\s*(?:\/\/.*)?$/m.test(source)) {
    throw new Error("`trial:` / `prompt:` lines not found in paywall.config.ts (keep them on one line)");
  }
  const previous = detectRecipe(source);
  const demoFree = /^(\s*)("your-free-action":\s*).+?,(\s*\/\/.*)?$/m;
  const demoPro = /^(\s*)("premium-demo":\s*).+?,(\s*\/\/.*)?$/m;
  const missing = [
    ...(demoFree.test(source) ? [] : ["your-free-action"]),
    ...(demoPro.test(source) ? [] : ["premium-demo"]),
  ];
  let output = source
    .replace(/^(\s*)trial:\s*.+?,(\s*\/\/.*)?$/m, `$1trial: ${recipe.trial},$2`)
    .replace(/^(\s*)prompt:\s*.+?,(\s*\/\/.*)?$/m, `$1prompt: ${recipe.prompt},$2`)
    .replace(demoFree, `$1$2${recipe.demoFree}, // ${recipe.demoFreeNote}`)
    .replace(demoPro, `$1$2${recipe.demoPro}, // ${recipe.demoProNote}`);
  // paidOnly: exactly one line, right after prompt, or none.
  output = output.replace(/^\s*paidOnly:\s*true,.*\n/m, "");
  if (recipe.paidOnly) {
    output = output.replace(
      /^(\s*)prompt:\s*.+?,(?:\s*\/\/.*)?$/m,
      (line, indent) => `${line}\n${indent}paidOnly: true, // no free plan: the store listing must say so`,
    );
  }
  return { output, changed: output !== source, previous, missing };
}

/**
 * Set (or clear) the listing disclosure in site.config.ts: the `store:
 * { paidDisclosure: "…" }` entry prep-store-submission prints.
 * @param {string} siteSource content of apps/extension/site.config.ts
 * @param {string} text disclosure sentence, "" to clear
 */
export function applyPaidDisclosure(siteSource, text) {
  const line = /^(\s*)paidDisclosure:\s*"[^"]*",/m;
  if (!line.test(siteSource)) throw new Error("`paidDisclosure:` not found in site.config.ts");
  const output = siteSource.replace(line, `$1paidDisclosure: ${JSON.stringify(text)},`);
  return { output, changed: output !== siteSource };
}
