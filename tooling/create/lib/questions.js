/**
 * The questionnaire: every question the full wizard asks, in order, and
 * the answers as one object. Flags answer a question without asking; a
 * headless run (no prompter) takes the flag, else the default. Every
 * default is what the clone says now (its name, palette, modules, sign-in,
 * plans, provider, recipe), and an answer equal to that comes back as "no
 * change", so a re-run never undoes the first run. Reads the tree, writes
 * nothing; the preflights are seams, so the whole flow runs in tests.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { APPLY_PATHS } from "./apply.js";
import { firebasePreflight } from "./firebase-setup.js";
import { markersIntact, resolveBackend, resolveSelection, SCOPE_MINIMAL_KEEP } from "./modules.js";
import { BILLING_MODELS, detectBillingModel } from "./monetization.js";
import { DOCS } from "./next-steps.js";
import { createOutput } from "./output.js";
import { detectPalette, PALETTES } from "./palettes.js";
import { currentProvider, PAYMENT_PROVIDERS } from "./payments-setup.js";
import { color as c } from "./prompts.js";
import { detectRecipe, RECIPES } from "./recipes.js";
import { readStringField, SIGN_IN_POLICIES } from "./site-config.js";
import { supabasePreflight, TOKENS_URL } from "./supabase-setup.js";

export const BACKEND_IDS = ["backend-firebase", "backend-supabase"];
/** The menu entry that keeps a hand-edited file as it is. */
const AS_IS = "as-is";

/** First sentence of a module description, short enough for one line. */
const blurb = (text = "") => {
  const first = text.split(/(?<=\.)\s/)[0];
  return first.length > 72 ? `${first.slice(0, 71)}…` : first;
};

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
 * One question per module, in dependency order; a module whose dependency
 * was dropped is dropped without asking (its question would be a lie).
 * @param {any[]} offered
 * @param {string[]} unchosen the backend-* modules that do not ship
 * @param {any} prompter
 * @param {import("./output.js").Output} out
 */
async function walkModules(offered, unchosen, prompter, out) {
  /** @type {string[]} */
  const keepIds = [];
  const ordered = [...offered].sort((a, b) => (a.dependsOn ?? []).length - (b.dependsOn ?? []).length);
  out.say("");
  for (const m of ordered) {
    const missing = (m.dependsOn ?? []).filter(
      (/** @type {string} */ dep) =>
        unchosen.includes(dep) || (offered.some((o) => o.id === dep) && !keepIds.includes(dep)),
    );
    if (missing.length > 0) out.say(`  ${c.dim(`${m.id}: dropped, needs ${missing.join(", ")}`)}`);
    else if (await prompter.confirm(`  Keep ${m.id}? ${c.dim(blurb(m.description))}`, true)) keepIds.push(m.id);
  }
  return keepIds;
}

/**
 * The optional modules to keep. Stack modules follow the backend answer,
 * never the scope lists or the walkthrough: the unchosen stack is always
 * dropped, the chosen one always kept.
 * @param {any[]} modules
 * @param {string[]} availableBackends
 * @param {"firebase" | "supabase"} backend
 * @param {Context} ctx
 */
async function askModules(modules, availableBackends, backend, { root, args, prompter, out }) {
  const backendId = `backend-${backend}`;
  const unchosen = BACKEND_IDS.filter((id) => id !== backendId);
  // Seller-internal modules (module.json "internal": true) are never offered.
  const optional = modules.filter((m) => m.removable !== false && m.internal !== true && !BACKEND_IDS.includes(m.id));
  // The kit ships both stacks; a clone the wizard configured ships one.
  const fresh = availableBackends.length === BACKEND_IDS.length;

  // A module can still be dropped only while its wiring carries its
  // markers: the first run strips them (unless --keep-markers), and a drop
  // without them would delete the files and leave their imports.
  const locked = optional.filter((m) => !markersIntact(root, m)).map((m) => m.id);
  const offered = optional.filter((m) => !locked.includes(m.id));
  if (locked.length > 0) {
    out.say(
      c.dim(
        `  kept: ${locked.join(", ")} (an earlier run stripped their wiring markers, so the wizard can no longer prune them)`,
      ),
    );
  }
  const scopeKeep = (/** @type {string} */ scope) =>
    scope === "minimal"
      ? SCOPE_MINIMAL_KEEP.filter((id) => offered.some((o) => o.id === id))
      : offered.map((m) => m.id);

  /** @type {string[]} */
  let keepIds;
  if (args.keep !== null) {
    if (args.scope !== null) out.say(c.dim("  --keep overrides --scope"));
    const value = args.keep.trim().toLowerCase();
    keepIds =
      value === "all"
        ? offered.map((m) => m.id)
        : value === "none"
          ? []
          : value
              .split(",")
              .map((s) => s.trim())
              .filter(Boolean);
  } else if (args.scope !== null) {
    keepIds = scopeKeep(args.scope);
  } else if (!prompter || offered.length === 0) {
    keepIds = offered.map((m) => m.id); // --yes without --keep or --scope keeps everything
  } else {
    // One scope question first; the per-module walkthrough is behind
    // "choose". A configured clone defaults to keeping what it has.
    const scope = await prompter.select(
      "\nModules",
      [
        { name: "minimal", hint: "billing + paywall + website template; the rest stays in git history" },
        { name: "everything", hint: fresh ? "every optional module" : "every optional module this clone still has" },
        { name: "choose", hint: "decide one by one" },
      ],
      fresh ? "minimal" : "everything",
    );
    keepIds = scope === "choose" ? await walkModules(offered, unchosen, prompter, out) : scopeKeep(scope);
  }
  keepIds.push(...locked.filter((id) => !keepIds.includes(id)));
  keepIds = keepIds.filter((id) => !BACKEND_IDS.includes(id) || id === backendId);
  if (availableBackends.includes(backendId) && !keepIds.includes(backendId)) keepIds.push(backendId);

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
  const selection = await askModules(modules, availableBackends, found.backend, ctx);
  const kept = (/** @type {string} */ id) => modules.some((m) => m.id === id) && !selection.drop.includes(id);
  const ignored = (/** @type {string} */ flag, /** @type {string | null} */ value, /** @type {string} */ module) => {
    if (value !== null) out.say(c.dim(`  ${flag} ${value} ignored: ${module} is dropped`));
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

  // A clone that pruned billing on an earlier run has no billing module.
  const billingKept = kept("billing");
  // The billing model rewrites the pricing display and brings its recipe
  // (credit models wall on the server-side balance, not a nudge).
  const billingModel = billingKept
    ? await ask({
        flag: args.billingModel,
        current: current.billingModel,
        prompter,
        title: "\nBilling model",
        choices: Object.entries(BILLING_MODELS).map(([model, m]) => ({ name: model, hint: m.hint })),
        asIs: "keep the plans in site.config.ts (they match no model)",
        note: `what customers buy · ${DOCS}/guides/billing/`,
      })
    : ignored("--billing-model", args.billingModel, "billing");
  const modelRecipe = billingModel
    ? BILLING_MODELS[/** @type {keyof typeof BILLING_MODELS} */ (billingModel)].recipe
    : null;

  // The provider is config only: all three adapters ship, and one
  // PAYMENT_PROVIDER selects per deploy.
  const provider = billingKept
    ? (args.payments ??
      (prompter
        ? await prompter.select(
            "\nPayment provider",
            PAYMENT_PROVIDERS.map((p) => ({ name: p })),
            PAYMENT_PROVIDERS.includes(current.provider) ? current.provider : "stripe",
          )
        : current.provider))
    : ignored("--payments", args.payments, "billing");

  const recipe =
    kept("paywall") && paywallSource !== null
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
      : ignored("--recipe", args.recipe, "paywall");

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
