/**
 * Every question the full wizard asks, in order, answered as one object. A
 * flag answers its question without asking, and a headless run (no
 * prompter) takes the flag, else the default. Each default is what the
 * clone says now (only a fresh kit starts popup-only), and an answer equal
 * to it comes back as "no change", so a rerun never undoes the first run.
 * Reads the tree and writes nothing.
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
/** Why a module the answer would drop stays. */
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
 * The answers, read back from a clone: the defaults of a rerun, and what an
 * update (lib/update.js) sets a release up with. Null where the clone does
 * not say, such as a paywall you edited until it matches no recipe.
 * @param {string} root
 * @param {any[]} modules
 */
export function readAnswers(root, modules) {
  const read = (/** @type {string} */ path) =>
    existsSync(join(root, path)) ? readFileSync(join(root, path), "utf8") : "";
  const has = (/** @type {string} */ id) => modules.some((m) => m.id === id);
  const site = read(APPLY_PATHS.siteConfig);
  const stack = modules.find((m) => BACKEND_IDS.includes(m.id));
  return {
    name: readStringField(site, "name"),
    description: readStringField(site, "description"),
    palette: detectPalette(read(APPLY_PATHS.extensionCss)),
    backend: stack?.id.replace("backend-", "") ?? null,
    sidePanel: has("sidepanel") ? "yes" : "no",
    onPage: has("on-page") ? "yes" : "no",
    signIn: readStringField(site, "signIn"),
    billingModel: has("billing") ? detectBillingModel(site) : FREE,
    payments: has("billing") ? (shippedProviders(modules.map((m) => m.id)).at(-1) ?? null) : null,
    recipe: detectRecipe(read(APPLY_PATHS.paywallConfig)),
    keepMarkers: stack !== undefined && markersIntact(root, stack),
  };
}

/**
 * A menu question, answered by its flag first. `current` is what the clone
 * says now; when it matches no choice, an as-is entry keeps it. Returns the
 * new value, or null for no change.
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
 * The brand colors of the extension and the website. The kit's palettes
 * come first, then any other file in packages/ui/palettes/ (your own).
 * An explicit --palette always applies, even the one the clone has, so it
 * also recolors the pages with marked colors to match.
 * @param {string | null} current the palette the clone has
 * @param {Context} ctx
 */
async function askPalette(current, { root, args, prompter }) {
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
 * The backend stack (a configured clone ships exactly one), and what the
 * wizard knows about its CLI login or access token, printed under the
 * answer.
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
  // Only a local look for a Supabase token: the project step asks for one
  // when there is none.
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
 * wiring carries its markers, `locked` once a run stripped them (a drop
 * then would delete the files and leave their imports), `absent` once a
 * run dropped it. The first run strips every marker unless --keep-markers.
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
 * The popup's tabs, also docked in Chrome's side panel. A fresh clone
 * defaults to popup-only, a configured one to what it has.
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
 * The on-page demo (module on-page): a content script on every https page
 * that renders the status card and the page's walls. It needs billing, so a
 * free extension has none. It carries no wiring markers, so a configured
 * clone can still drop it. A fresh clone defaults to dropping it (its
 * https://*\/* match is the manifest's only access to websites), a
 * configured one to what it has.
 * @param {boolean} present the on-page module is in this clone
 * @param {boolean} billingKept
 * @param {boolean} fresh
 * @param {Context} ctx
 * @returns {Promise<boolean>} whether the on-page demo ships
 */
async function askOnPage(present, billingKept, fresh, { args, prompter, out }) {
  if (!present || !billingKept) {
    const why = present ? "the extension is free" : "an earlier run dropped the on-page demo";
    if (args.onPage === "yes") out.say(c.dim(`  --on-page yes ignored: ${why}`));
    return false;
  }
  if (args.onPage !== null) return args.onPage === "yes";
  if (!prompter) return true;
  const answer = await prompter.select(
    "\nOn-page UI",
    [
      { name: "no", hint: "popup only: no content script, no access to websites" },
      { name: "yes", hint: "the demo status card and walls on every https page (asks to read all websites)" },
    ],
    fresh ? "no" : "yes",
    { note: `the kit's on-page demo · ${DOCS}/guides/content-scripts/` },
  );
  return answer === "yes";
}

/**
 * What customers buy, or `free`. Free drops the billing module (checkout,
 * plans, entitlements and the paywall); a model rewrites the plans in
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
      ...(state === "open"
        ? [{ name: FREE, hint: "no payments: checkout, plans, the paywall and the on-page script come out" }]
        : []),
    ],
    asIs: "keep the plans in site.config.ts (they match no model)",
    note: `what customers buy · ${DOCS}/guides/billing/`,
  });
  return answer === FREE ? { keep: false, model: null } : { keep: true, model: answer };
}

/**
 * The payment provider, among the ones the clone ships: Stripe always, and
 * each other provider while its module is still here. Asking for one the
 * clone no longer ships is an error. Asked only when there is a choice,
 * and defaults to what the clone records.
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
 * The modules the answers decide. Billing, the side panel, the on-page demo
 * and the payment providers follow their questions (Stripe is part of
 * billing), the stack modules follow the backend answer, and every other
 * module stays: the website, broadcasts, and any module of your own.
 * @param {any[]} modules
 * @param {{ backend: "firebase" | "supabase", availableBackends: string[], billing: boolean, sidePanel: boolean, onPage: boolean, provider: string | null, locked: string[] }} answers
 * @param {import("./output.js").Output} out
 */
function selectModules(modules, { backend, availableBackends, billing, sidePanel, onPage, provider, locked }, out) {
  const backendId = `backend-${backend}`;
  const unchosen = BACKEND_IDS.filter((id) => id !== backendId);
  const dropped = [
    ...(billing ? [] : ["billing"]),
    ...(sidePanel ? [] : ["sidepanel"]),
    ...(onPage ? [] : ["on-page"]),
    ...Object.entries(PROVIDER_MODULES)
      .filter(([name, id]) => name !== provider && !locked.includes(id))
      .map(([, id]) => id),
  ];
  // Seller-internal modules (module.json "internal": true) never ship, and
  // the starter repository's own files ("starterOnly": true) leave every clone.
  const keepIds = modules
    .filter(
      (m) => m.removable !== false && m.internal !== true && m.starterOnly !== true && !BACKEND_IDS.includes(m.id),
    )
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
  // The Firebase CLI check runs while you type the first answers,
  // so its result is ready by the time the backend is chosen.
  const preflight = prompter
    ? preflights.firebase().catch(() => ({ installed: false, version: null, email: null }))
    : null;

  // Every question below defaults to what the clone says now.
  const current = readAnswers(root, modules);
  const currentName = current.name ?? "ExtensionStart";
  const currentDescription = current.description ?? "";
  const name = args.name ?? (prompter ? await prompter.ask("Extension name", currentName) : currentName);
  const description =
    args.description ??
    (prompter ? await prompter.ask("One-line description", currentDescription) : currentDescription);

  const palette = await askPalette(current.palette, ctx);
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

  // The first screen of a signed-out user. The paywall asks for an account
  // in front of checkout either way.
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

  // A billing model rewrites the plans and brings its recipe (the credit
  // models wall on the server-side balance); free drops billing and the
  // paywall.
  const billing = await askBilling(billingState, current.billingModel, ctx);
  const billingKept = billing.keep;
  const billingModel = billing.model;
  const modelRecipe = billingModel
    ? BILLING_MODELS[/** @type {keyof typeof BILLING_MODELS} */ (billingModel)].recipe
    : null;

  // Stripe always ships, and each other provider is a module the answer
  // keeps or drops, so a configured clone offers only Stripe and the one it
  // kept. PAYMENT_PROVIDER picks between them per deploy.
  const shipped = shippedProviders(modules.map((m) => m.id));
  const recorded = currentProvider(root, found.backend);
  const provider = billingKept ? await askProvider(shipped, recorded, ctx) : ignored("--payments", args.payments);

  const recipe =
    billingKept && existsSync(join(root, APPLY_PATHS.paywallConfig))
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

  const onPage = await askOnPage(
    modules.some((m) => m.id === "on-page"),
    billingKept,
    fresh,
    ctx,
  );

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
    { backend: found.backend, availableBackends, billing: billingKept, sidePanel, onPage, provider, locked },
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
    providerChanged: provider !== null && provider !== recorded,
    recipe,
  };
}
