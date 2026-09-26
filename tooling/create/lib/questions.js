/**
 * The questionnaire: every question the full wizard asks, in order, and
 * the answers as one object. Flags answer a question without asking; a
 * headless run (no prompter) takes the flag, else the default. Every
 * default is what the clone says now (its name, palette, side panel,
 * sign-in, plans, provider, recipe; only the kit itself starts popup-only),
 * and an answer equal to that comes back as "no change", so a re-run never
 * undoes the first run. Reads the tree, writes
 * nothing; the preflights are seams, so the whole flow runs in tests.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { APPLY_PATHS } from "./apply.js";
import { firebasePreflight } from "./firebase-setup.js";
import { markersIntact, resolveBackend, resolveSelection } from "./modules.js";
import { BILLING_MODELS, detectBillingModel, FREE } from "./monetization.js";
import { DOCS } from "./next-steps.js";
import { createOutput } from "./output.js";
import { detectPalette, PALETTES } from "./palettes.js";
import { currentProvider, PROVIDER_MODULES, providerRemoved, shippedProviders } from "./payments-setup.js";
import { color as c } from "./prompts.js";
import { detectRecipe, RECIPES } from "./recipes.js";
import { readStringField, SIGN_IN_POLICIES } from "./site-config.js";
import { supabasePreflight, TOKENS_URL } from "./supabase-setup.js";

export const BACKEND_IDS = ["backend-firebase", "backend-supabase"];
/** The menu entry that keeps a hand-edited file as it is. */
const AS_IS = "as-is";
/** Why a module stays that the answer would drop. */
const LOCKED = (/** @type {string} */ id) =>
  `an earlier run stripped the ${id} wiring markers, so the wizard can no longer prune it`;

/**
 * @typedef {{ installed: boolean, version: string | null, email: string | null }} FirebaseCli
 * @typedef {{
 *   name: string, description: string, branded: boolean, palette: string | null,
 *   backend: "firebase" | "supabase",
 *   firebaseCli: FirebaseCli | null,
 *   supabaseToken: { found: boolean, source: string | null } | null,
 *   selection: ReturnType<typeof resolveSelection>,
 *   signIn: string | null, billingModel: string | null, billingKept: boolean,
 *   provider: string | null, providerChanged: boolean, recipe: string | null,
 * }} Answers
 *   palette, signIn, billingModel, recipe: the new value, null to leave it
 *   as it is;
 *   provider: the clone's provider (null without billing), providerChanged:
 *   whether the answer differs from what the clone records
 * @typedef {{
 *   root: string,
 *   args: import("./args.js").Args,
 *   prompter: any,
 *   out: import("./output.js").Output,
 * }} Context
 */

/**
 * A question with a menu, answered by its flag first. `current` is what the
 * clone says now; when it matches no choice, an as-is entry keeps it.
 * Returns the new value, or null for no change.
 * @param {{
 *   flag: string | null,
 *   current: string | null,
 *   prompter: any,
 *   title: string,
 *   choices: Array<{ name: string, hint?: string }>,
 *   fallback?: string | null,
 *   asIs?: string,
 *   note: string,
 *   headless?: string | null,
 * }} q fallback: the default (else current); headless: the answer without a prompter
 */
async function ask({ flag, current, prompter, title, choices, fallback = null, asIs, note, headless = null }) {
  let answer = flag;
  if (answer === null && prompter) {
    const menu = current === null && asIs ? [{ name: AS_IS, hint: asIs }, ...choices] : choices;
    answer = await prompter.select(title, menu, fallback ?? current ?? AS_IS, { note });
  } else if (answer === null) {
    answer = headless;
  }
  return answer === AS_IS || answer === current ? null : answer;
}

/**
 * The palette: the brand colors of the extension and the website. The
 * kit's palettes come first in menu order, then any other file in
 * packages/ui/palettes/ (a buyer's own). An explicit --palette always
 * applies, even the palette the clone has: that recolors the pages with
 * marked colors to match it.
 * @param {Context} ctx
 */
async function askPalette({ root, args, prompter }) {
  const current = detectPalette(readFileSync(join(root, APPLY_PATHS.extensionCss), "utf8"));
  const files = readdirSync(join(root, "packages/ui/palettes"))
    .filter((file) => file.endsWith(".css"))
    .map((file) => file.slice(0, -".css".length));
  const available = [
    ...Object.keys(PALETTES).filter((id) => files.includes(id)),
    ...files.filter((id) => !Object.hasOwn(PALETTES, id)).sort(),
  ];
  if (args.palette !== null && !available.includes(args.palette)) {
    throw new Error(
      `Unknown --palette "${args.palette}". Valid: ${available.join(", ")} (the files in packages/ui/palettes/)`,
    );
  }
  if (args.palette !== null || !prompter) return args.palette;
  const known = current !== null && available.includes(current);
  const choices = available.map((id) => ({
    name: id,
    hint: PALETTES[/** @type {keyof typeof PALETTES} */ (id)]?.hint ?? `your own (packages/ui/palettes/${id}.css)`,
  }));
  if (!known) choices.unshift({ name: AS_IS, hint: `keep ${current}.css, which is not in packages/ui/palettes/` });
  const palette = await prompter.select("\nColor palette", choices, known ? current : AS_IS, {
    note: `the brand colors of the extension and the website · ${DOCS}/guides/theming/#palettes`,
  });
  return palette === AS_IS || palette === current ? null : palette;
}

/**
 * The backend stack (exactly one backend-* module ships), and what the
 * wizard knows about its CLI login or access token, said under the answer.
 * @param {string[]} availableBackends the backend-* modules this clone has
 * @param {Promise<FirebaseCli> | null} preflight
 * @param {() => { found: boolean, source: string | null }} findSupabaseToken
 * @param {Context} ctx
 */
async function askBackend(availableBackends, preflight, findSupabaseToken, { args, prompter, out }) {
  let requested = args.backend;
  if (requested === null && prompter && availableBackends.length > 1) {
    requested = await prompter.select(
      "\nBackend",
      [
        { name: "firebase", hint: "Cloud Functions + Firestore + Firebase Auth" },
        { name: "supabase", hint: "Edge Functions + Postgres + Supabase Auth" },
      ],
      "firebase",
    );
  }
  const backend = resolveBackend(requested, availableBackends);
  if (!prompter) out.kv("backend", backend);

  /** @type {FirebaseCli | null} */
  let firebaseCli = null;
  if (preflight && backend === "firebase") {
    firebaseCli = await preflight;
    out.say(
      c.dim(
        !firebaseCli.installed
          ? `  firebase CLI not found: install it and log in before the sign-in step (${DOCS}/getting-started/quickstart/#3-prepare-the-backend-cli)`
          : firebaseCli.email
            ? `  firebase CLI ${firebaseCli.version}, logged in as ${firebaseCli.email}`
            : `  firebase CLI ${firebaseCli.version}, not logged in (firebase login --reauth)`,
      ),
    );
  }
  // Supabase: a local look for an access token; the project step asks for
  // one otherwise, so the question comes either way.
  /** @type {{ found: boolean, source: string | null } | null} */
  let supabaseToken = null;
  if (prompter && backend === "supabase") {
    supabaseToken = findSupabaseToken();
    out.say(
      c.dim(
        supabaseToken.found
          ? `  Supabase access token found (${supabaseToken.source === "env" ? "SUPABASE_ACCESS_TOKEN" : "supabase login"})`
          : `  no Supabase access token yet: the project step asks for one (supabase login, or ${TOKENS_URL})`,
      ),
    );
  }
  return { backend, firebaseCli, supabaseToken };
}

/**
 * Whether the wizard can still drop an optional module: `open` while its
 * wiring carries its markers, `locked` once a run stripped them (the first
 * run does, unless --keep-markers: a drop without them would delete the
 * files and leave their imports), `absent` once a run dropped it.
 * @param {string} root
 * @param {any[]} modules
 * @param {string} id
 * @returns {"open" | "locked" | "absent"}
 */
function moduleState(root, modules, id) {
  const m = modules.find((x) => x.id === id);
  if (m === undefined) return "absent";
  return markersIntact(root, m) ? "open" : "locked";
}

/**
 * The side panel: the popup's tabs, also docked in Chrome's side panel. A
 * fresh clone defaults to popup-only, a configured one to what it has.
 * @param {"open" | "locked" | "absent"} state the sidepanel module in this clone
 * @param {boolean} fresh
 * @param {Context} ctx
 * @returns {Promise<boolean>} whether the side panel ships
 */
async function askSidePanel(state, fresh, { args, prompter, out }) {
  if (state === "absent") {
    if (args.sidePanel === "yes") out.say(c.dim("  --side-panel yes ignored: an earlier run dropped the side panel"));
    return false;
  }
  if (state === "locked") {
    if (args.sidePanel === "no") out.say(c.dim(`  --side-panel no ignored: ${LOCKED("sidepanel")}`));
    return true;
  }
  if (args.sidePanel !== null) return args.sidePanel === "yes";
  if (!prompter) return true;
  const answer = await prompter.select(
    "\nSide panel",
    [
      { name: "no", hint: "popup only" },
      { name: "yes", hint: "the popup's tabs, also docked in Chrome's side panel" },
    ],
    fresh ? "no" : "yes",
    { note: `a second surface for the same UI · ${DOCS}/guides/surfaces/` },
  );
  return answer === "yes";
}

/**
 * What customers buy, or `free`. Free drops the billing module (checkout,
 * plans, entitlements, and the paywall); a model rewrites the plans in
 * site.config.ts and brings its paywall recipe. A clone without billing is
 * free already, and one whose billing lost its markers can no longer go
 * free.
 * @param {"open" | "locked" | "absent"} state the billing module in this clone
 * @param {string | null} current the model site.config.ts sells
 * @param {Context} ctx
 * @returns {Promise<{ keep: boolean, model: string | null }>} model: the new value, null for no change
 */
async function askBilling(state, current, { args, prompter, out }) {
  if (state === "absent") {
    if (args.billingModel !== null && args.billingModel !== FREE) {
      out.say(c.dim(`  --billing-model ${args.billingModel} ignored: an earlier run dropped billing`));
    }
    return { keep: false, model: null };
  }
  let flag = args.billingModel;
  if (state === "locked" && flag === FREE) {
    out.say(c.dim(`  --billing-model free ignored: ${LOCKED("billing")}`));
    flag = null;
  }
  const answer = await ask({
    flag,
    current,
    prompter,
    title: "\nBilling model",
    choices: [
      ...Object.entries(BILLING_MODELS).map(([model, m]) => ({ name: model, hint: m.hint })),
      ...(state === "open" ? [{ name: FREE, hint: "no payments: checkout, plans, and the paywall come out" }] : []),
    ],
    asIs: "keep the plans in site.config.ts (they match no model)",
    note: `what customers buy · ${DOCS}/guides/billing/`,
  });
  return answer === FREE ? { keep: false, model: null } : { keep: true, model: answer };
}

/**
 * The payment provider, among the ones the clone ships: Stripe always,
 * and each other provider while its module is still here. A provider the
 * clone no longer ships is an error, not a plan. Asked only when there is
 * a choice; defaults to what the clone records.
 * @param {string[]} shipped what shippedProviders returns for this clone
 * @param {string} current the provider the clone records
 * @param {Context} ctx
 */
async function askProvider(shipped, current, { args, prompter }) {
  if (args.payments !== null) {
    if (!shipped.includes(args.payments)) throw new Error(providerRemoved(args.payments, shipped));
    return args.payments;
  }
  const fallback = shipped.includes(current) ? current : "stripe";
  if (!prompter || shipped.length === 1) return fallback;
  return prompter.select(
    "\nPayment provider",
    shipped.map((name) => ({ name })),
    fallback,
    {
      note: `Stripe always stays; the providers you do not pick come out · ${DOCS}/guides/billing/#set-up-a-payment-provider`,
    },
  );
}

/**
 * The modules the answers decide. Billing, the side panel, and the payment
 * providers follow their questions (the unchosen providers' modules go;
 * Stripe is part of billing), the stack modules the backend answer (the
 * unchosen stack never ships), and every other module stays: the website,
 * broadcasts, and any module of your own.
 * @param {any[]} modules
 * @param {{ backend: "firebase" | "supabase", availableBackends: string[], billing: boolean, sidePanel: boolean, provider: string | null, locked: string[] }} answers
 * @param {import("./output.js").Output} out
 */
function selectModules(modules, { backend, availableBackends, billing, sidePanel, provider, locked }, out) {
  const backendId = `backend-${backend}`;
  const unchosen = BACKEND_IDS.filter((id) => id !== backendId);
  const dropped = [
    ...(billing ? [] : ["billing"]),
    ...(sidePanel ? [] : ["sidepanel"]),
    ...Object.entries(PROVIDER_MODULES)
      .filter(([name, id]) => name !== provider && !locked.includes(id))
      .map(([, id]) => id),
  ];
  // Seller-internal modules (module.json "internal": true) never ship.
  const keepIds = modules
    .filter((m) => m.removable !== false && m.internal !== true && !BACKEND_IDS.includes(m.id))
    .map((m) => m.id)
    .filter((id) => !dropped.includes(id));
  if (availableBackends.includes(backendId)) keepIds.push(backendId);

  const selection = resolveSelection(modules, keepIds, { exclude: unchosen, pinned: locked });
  for (const note of selection.forcedDrops) out.say(c.dim(`  dropped: ${note}, which this clone does not ship`));
  for (const note of selection.forcedKeeps) out.warn(`keeping ${note}`);
  return selection;
}

/**
 * @param {string} root repo root
 * @param {{
 *   args: import("./args.js").Args,
 *   prompter: any,
 *   modules: any[],
 *   out?: import("./output.js").Output,
 *   preflights?: { firebase: () => Promise<FirebaseCli>, supabase: () => { found: boolean, source: string | null } },
 * }} deps
 * @returns {Promise<Answers>}
 */
export async function askQuestions(
  root,
  {
    args,
    prompter,
    modules,
    out = createOutput(),
    preflights = { firebase: () => firebasePreflight(), supabase: () => supabasePreflight() },
  },
) {
  /** @type {Context} */
  const ctx = { root, args, prompter, out };
  // The Firebase readiness check runs while the buyer types the first
  // answers, so its result is ready by the time the backend is chosen.
  const preflight = prompter
    ? preflights.firebase().catch(() => ({ installed: false, version: null, email: null }))
    : null;

  const site = readFileSync(join(root, APPLY_PATHS.siteConfig), "utf8");
  const currentName = readStringField(site, "name") ?? "ExtensionStart";
  const currentDescription = readStringField(site, "description") ?? "";
  const name = args.name ?? (prompter ? await prompter.ask("Extension name", currentName) : currentName);
  const description =
    args.description ??
    (prompter ? await prompter.ask("One-line description", currentDescription) : currentDescription);

  const palette = await askPalette(ctx);
  const availableBackends = BACKEND_IDS.filter((id) => modules.some((m) => m.id === id));
  const found = await askBackend(availableBackends, preflight, preflights.supabase, ctx);
  const billingState = moduleState(root, modules, "billing");
  const sidePanelState = moduleState(root, modules, "sidepanel");
  // The kit ships both stacks; a clone the wizard configured ships one.
  const fresh = availableBackends.length === BACKEND_IDS.length;
  const sidePanel = await askSidePanel(sidePanelState, fresh, ctx);
  const ignored = (/** @type {string} */ flag, /** @type {string | null} */ value) => {
    if (value !== null) out.say(c.dim(`  ${flag} ${value} ignored: the extension is free`));
    return null;
  };

  // Every question below defaults to what the clone says now.
  const paywallPath = join(root, APPLY_PATHS.paywallConfig);
  const paywallSource = existsSync(paywallPath) ? readFileSync(paywallPath, "utf8") : null;
  const current = {
    signIn: readStringField(site, "signIn"),
    billingModel: detectBillingModel(site),
    provider: currentProvider(root, found.backend),
    recipe: paywallSource === null ? null : detectRecipe(paywallSource),
  };

  // Sign-in: the first screen of a signed-out user. The paywall asks for
  // an account in front of checkout either way.
  const signIn = await ask({
    flag: args.signIn,
    current: current.signIn,
    prompter,
    title: "\nSign-in",
    choices: Object.entries(SIGN_IN_POLICIES).map(([policy, p]) => ({ name: policy, hint: p.hint })),
    fallback:
      current.signIn !== null && Object.hasOwn(SIGN_IN_POLICIES, current.signIn) ? current.signIn : "when-needed",
    note: `when to ask for an account · ${DOCS}/guides/auth/#when-sign-in-is-asked`,
  });

  // The billing model rewrites the pricing display and brings its recipe
  // (credit models wall on the server-side balance, not a nudge); free
  // drops billing and the paywall.
  const billing = await askBilling(billingState, current.billingModel, ctx);
  const billingKept = billing.keep;
  const billingModel = billing.model;
  const modelRecipe = billingModel
    ? BILLING_MODELS[/** @type {keyof typeof BILLING_MODELS} */ (billingModel)].recipe
    : null;

  // The provider: Stripe always ships, and each other provider is a module
  // the answer keeps or drops, so a configured clone offers only Stripe and
  // the one it kept. PAYMENT_PROVIDER selects among them per deploy.
  const shipped = shippedProviders(modules.map((m) => m.id));
  const provider = billingKept
    ? await askProvider(shipped, current.provider, ctx)
    : ignored("--payments", args.payments);

  const recipe =
    billingKept && paywallSource !== null
      ? await ask({
          flag: args.recipe,
          current: current.recipe,
          prompter,
          title: "\nPaywall recipe",
          choices: Object.entries(RECIPES).map(([r, spec]) => ({ name: r, hint: spec.hint })),
          fallback: modelRecipe ?? current.recipe,
          asIs: "keep paywall.config.ts (it matches no recipe)",
          note: `what stays free, and when the wall shows · ${DOCS}/guides/paywall/`,
          headless: modelRecipe,
        })
      : ignored("--recipe", args.recipe);

  // A provider module an earlier run stripped stays, whatever the answer.
  const lockedProviders = Object.entries(PROVIDER_MODULES).filter(
    ([, id]) => moduleState(root, modules, id) === "locked",
  );
  for (const [name, id] of lockedProviders) {
    if (provider !== null && provider !== name) out.say(c.dim(`  ${name} stays: ${LOCKED(id)}`));
  }
  const locked = [
    ...(billingState === "locked" ? ["billing"] : []),
    ...(sidePanelState === "locked" ? ["sidepanel"] : []),
    ...lockedProviders.map(([, id]) => id),
  ];
  const selection = selectModules(
    modules,
    { backend: found.backend, availableBackends, billing: billingKept, sidePanel, provider, locked },
    out,
  );

  return {
    name,
    description,
    branded: name !== currentName || description !== currentDescription,
    palette,
    ...found,
    selection,
    signIn,
    billingModel,
    billingKept,
    provider,
    providerChanged: provider !== null && provider !== current.provider,
    recipe,
  };
}
