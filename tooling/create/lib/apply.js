/**
 * The apply phase, all or nothing. Every file the wizard writes and every
 * path it deletes is computed first, in a draft of the tree, and only then
 * committed. A transform that throws (an unterminated marker block, a
 * config line that moved) stops the run with the tree untouched, and
 * `--dry-run` runs the same planning, so it catches that too.
 *
 * Transforms chain through the draft: a file one step rewrote is read back
 * from the draft by the next step that edits it, and a deleted path reads
 * as missing.
 */
import { randomUUID } from "node:crypto";
import { existsSync, readdirSync, readFileSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, join, relative, sep } from "node:path";

import { hasEnv, setEnv } from "./env-file.js";
import { ensureExtensionKey, KEY_FILE, KEY_WRITTEN } from "./extension-key.js";
import { discoverModules, walkable, workspacePackages } from "./modules.js";
import { applyBillingModel } from "./monetization.js";
import { DOCS } from "./next-steps.js";
import {
  applyPalette,
  PALETTE_FILES,
  PALETTE_PAGES,
  paletteFile,
  readThemes,
  recolor,
  recolorEmbedded,
} from "./palettes.js";
import { pruneEnvExample, prunePackageJson, removePermissions, stripAllMarkers, stripMarkers } from "./prune.js";
import { applyPaidDisclosure, applyRecipe, PAID_DISCLOSURE } from "./recipes.js";
import { applySignInPolicy, applyStringFields, SITE_CONFIG } from "./site-config.js";

/** Repo-relative paths of the files the apply phase edits by name. */
export const APPLY_PATHS = {
  wxtConfig: "apps/extension/wxt.config.ts",
  envExample: "apps/extension/.env.example",
  env: "apps/extension/.env",
  siteConfig: SITE_CONFIG,
  paywallConfig: "apps/extension/paywall.config.ts",
  siteTemplate: "apps/site/src/site.ts",
  extensionCss: PALETTE_FILES[0],
  backendEnvExample: "backend/functions/.env.example",
};

/** The comment above a Supabase clone's provider line in the extension env. */
const SUPABASE_PROVIDER_NOTE = `# Payment provider the payments step sets up on the Supabase function,
# as its PAYMENT_PROVIDER secret. Server config, not bundled: only WXT_
# variables reach the extension.`;

/**
 * @typedef {{ path: string, isDir: boolean }} Deletion
 * @typedef {{ path: string, content: string, reason: string }} Write
 * @typedef {{ level: "ok" | "warn", text: string }} Note
 * @typedef {{
 *   deletions: Deletion[],
 *   wiringFiles: string[],
 *   depRemovals: string[],
 *   permissionRemovals: string[],
 *   envRemovals: string[],
 * }} PrunePlan what buildPlan (lib/modules.js) returns
 */

/**
 * @typedef {{
 *   dropIds: string[],
 *   plan: PrunePlan,
 *   backend: "firebase" | "supabase",
 *   brand: { name: string, description: string } | null,
 *   palette: string | null,
 *   signIn: string | null,
 *   billingModel: string | null,
 *   recipe: string | null,
 *   provider: string | null,
 *   keepMarkers: boolean,
 * }} ApplyInput
 *   brand, palette, signIn, billingModel, recipe, provider: the new value,
 *   null to leave it as it is.
 */

/**
 * Compute everything the apply phase writes and deletes. Each step reads
 * what the steps before it staged. Reads the disk, writes nothing, and
 * throws when a transform cannot apply.
 * @param {string} root repo root
 * @param {ApplyInput} input
 * @returns {{ writes: Write[], deletions: Deletion[], notes: Note[] }}
 */
export function planApply(root, input) {
  const draft = createDraft(input.plan.deletions);
  /** @type {Note[]} */
  const notes = [];
  /** @type {Stage} */
  const stage = {
    root,
    at: (path) => join(root, path),
    draft,
    need: reader(root, draft),
    ok: (text) => notes.push({ level: "ok", text }),
    warn: (text) => notes.push({ level: "warn", text }),
  };

  prune(root, draft, input);
  const envTemplate = stageEnvTemplate(stage, input);
  stageSiteConfig(stage, input);
  if (input.brand !== null) stageSiteTemplate(stage, input.brand);
  if (input.brand !== null) stageHostedPages(stage, input.brand.name);
  if (input.dropIds.includes("on-page")) stageInstallWarning(stage);
  if (input.palette !== null) stagePalette(stage, input.palette);
  if (input.backend === "firebase" && input.provider !== null) stageBackendProvider(stage, input.provider);
  if (input.recipe !== null) stageRecipe(stage, input.recipe);
  // The wiring markers have done their job once the prune ran, so the kept
  // files lose them too (--keep-markers keeps them for a later prune; git
  // history keeps every module restorable either way).
  sweep(root, draft, { markers: !input.keepMarkers });
  stageEnvFile(stage, envTemplate);
  stageExtensionKey(stage);
  stageFirefoxId(stage);

  return { writes: draft.writes(), deletions: input.plan.deletions, notes };
}

/**
 * The prune alone, every other module's markers kept: what the seller's
 * buyer export (tooling/sales/export-buyer-tree.mjs) applies to drop the
 * seller-internal modules. It runs the same transforms as planApply, so the
 * export and a buyer's wizard never disagree about what a module owns, and
 * none of the buyer's answers. Reads the disk, writes nothing.
 * @param {string} root repo root
 * @param {{ dropIds: string[], plan: PrunePlan }} input
 * @returns {{ writes: Write[], deletions: Deletion[] }}
 */
export function planPrune(root, { dropIds, plan }) {
  const draft = createDraft(plan.deletions);
  prune(root, draft, { dropIds, plan });
  sweep(root, draft, { markers: false });
  return { writes: draft.writes(), deletions: plan.deletions };
}

/**
 * Write the plan to disk: every file, then every deletion, then the folders
 * the deletions left empty (up to, never including, `root`). A failure
 * partway throws with `partial: true` when something was already written.
 * @param {string} root repo root
 * @param {{ writes: Write[], deletions: Deletion[] }} changes
 */
export function commitApply(root, { writes, deletions }) {
  let done = 0;
  try {
    for (const { path, content } of writes) {
      writeFileSync(path, content);
      done++;
    }
    for (const d of deletions) {
      rmSync(d.path, { recursive: d.isDir, force: true });
      done++;
    }
    for (const d of deletions) {
      for (
        let dir = dirname(d.path);
        dir.startsWith(root + sep) && existsSync(dir) && readdirSync(dir).length === 0;
        dir = dirname(dir)
      )
        rmdirSync(dir);
    }
  } catch (error) {
    throw Object.assign(new Error(error instanceof Error ? error.message : String(error)), { partial: done > 0 });
  }
}

/**
 * A draft of the tree. Reads see pending writes, a deleted path reads as
 * missing, and nothing touches the disk.
 * @param {Deletion[]} deletions
 */
export function createDraft(deletions = []) {
  /** @type {Map<string, { content: string, reason: string }>} */
  const writes = new Map();
  /** @param {string} path */
  const isDeleted = (path) => deletions.some((d) => path === d.path || (d.isDir && path.startsWith(d.path + sep)));
  /**
   * @param {string} path
   * @returns {string | null}
   */
  const read = (path) => {
    if (isDeleted(path)) return null;
    const pending = writes.get(path);
    if (pending) return pending.content;
    return existsSync(path) ? readFileSync(path, "utf8") : null;
  };
  return {
    isDeleted,
    read,
    /** @param {string} path */
    exists: (path) => read(path) !== null,
    /**
     * Stage new content and return whether it differs from what is there.
     * The plan prints the first reason a file was touched.
     * @param {string} path @param {string} content @param {string} reason
     */
    write(path, content, reason) {
      if (isDeleted(path)) throw new Error(`the plan both deletes and edits ${path}`);
      if (read(path) === content) return false;
      writes.set(path, { content, reason: writes.get(path)?.reason ?? reason });
      return true;
    },
    /** @returns {Write[]} */
    writes: () => [...writes].map(([path, w]) => ({ path, content: w.content, reason: w.reason })),
  };
}

/** @typedef {ReturnType<typeof createDraft>} Draft */

/**
 * What each planApply step works with. `need` reads a file through the
 * draft and treats a missing one as a plan error.
 * @typedef {{
 *   root: string,
 *   at: (path: string) => string,
 *   draft: Draft,
 *   need: (path: string) => string,
 *   ok: (text: string) => void,
 *   warn: (text: string) => void,
 * }} Stage
 */

/** @param {string} root @param {string} path */
const repoPath = (root, path) => relative(root, path).split(sep).join("/");

/**
 * @param {string} root repo root
 * @param {Draft} draft
 */
const reader = (root, draft) => (/** @type {string} */ path) => {
  const source = draft.read(path);
  if (source === null) throw new Error(`${repoPath(root, path)} is missing`);
  return source;
};

/**
 * The dropped modules' part of a run: their wiring markers, their npm
 * dependencies in every workspace package, the package exports and scripts
 * whose files they took (and their env variables set inline in a script),
 * their manifest permissions, their env slots, and the kept manifests'
 * entries for files they took.
 * @param {string} root repo root
 * @param {Draft} draft
 * @param {{ dropIds: string[], plan: PrunePlan }} input
 */
function prune(root, draft, { dropIds, plan }) {
  const need = reader(root, draft);
  for (const file of plan.wiringFiles) {
    if (draft.isDeleted(file)) continue;
    draft.write(file, stripMarkers(need(file), dropIds, repoPath(root, file)).output, "wiring markers");
  }
  for (const pkg of workspacePackages(root)) {
    if (draft.isDeleted(pkg)) continue;
    const isGone = (/** @type {string} */ target) => draft.isDeleted(join(dirname(pkg), target));
    draft.write(
      pkg,
      prunePackageJson(need(pkg), { names: plan.depRemovals, isGone, env: plan.envRemovals }),
      "dependencies and exports",
    );
  }
  if (plan.permissionRemovals.length > 0) {
    const wxt = join(root, APPLY_PATHS.wxtConfig);
    draft.write(wxt, removePermissions(need(wxt), plan.permissionRemovals), "permissions");
  }
  if (plan.envRemovals.length > 0) {
    const envExample = join(root, APPLY_PATHS.envExample);
    draft.write(envExample, pruneEnvExample(need(envExample), plan.envRemovals), "env template");
  }
  pruneManifestPaths(root, draft);
}

/**
 * A kept module can list a file a dropped module took with it (billing's
 * Supabase entitlement watcher, once the Supabase stack goes). Those entries
 * leave the kept manifests, so every path a clone's manifests name exists
 * and the manifests guard checks them in a configured clone too.
 * @param {string} root repo root
 * @param {Draft} draft
 */
function pruneManifestPaths(root, draft) {
  /** A path, or a glob's folder part before its first wildcard, that the prune deletes. */
  const gone = (/** @type {string} */ pattern) => {
    const parts = pattern.split("/");
    const wild = parts.findIndex((part) => part.includes("*"));
    const fixed = wild === -1 ? pattern : parts.slice(0, wild).join("/");
    return fixed !== "" && draft.isDeleted(join(root, fixed));
  };
  for (const { manifestPath } of discoverModules(root)) {
    const source = draft.read(manifestPath);
    if (source === null) continue;
    const manifest = JSON.parse(source);
    let changed = false;
    for (const key of ["files", "wiring"]) {
      if (!Array.isArray(manifest[key])) continue;
      const kept = manifest[key].filter((pattern) => !gone(pattern));
      if (kept.length !== manifest[key].length) {
        manifest[key] = kept;
        changed = true;
      }
    }
    if (changed) draft.write(manifestPath, JSON.stringify(manifest, null, 2) + "\n", "paths the prune removed");
  }
}

/**
 * The extension env template, after the prune took the dropped modules'
 * slots out of it. Returns the template the new .env is written from.
 * @param {Stage} stage
 * @param {ApplyInput} input
 */
function stageEnvTemplate({ at, draft, need, ok }, { backend, provider, keepMarkers }) {
  const envExample = at(APPLY_PATHS.envExample);
  // The template's own markers (a comment line per stack) have done their
  // job once the prune ran, and the .env written from it carries none.
  let template = keepMarkers ? need(envExample) : stripAllMarkers(need(envExample), { hashComments: true }).output;
  // The template defaults to firebase. A Supabase tree must default to its
  // own stack, or the build resolves the deleted firebase folder.
  if (backend === "supabase") template = setEnv(template, { WXT_BACKEND: "supabase" });
  // A function secret cannot be read back, so a Supabase clone records its
  // provider here, where the payments step reads it.
  if (backend === "supabase" && provider !== null) {
    template = hasEnv(template, "PAYMENT_PROVIDER")
      ? setEnv(template, { PAYMENT_PROVIDER: provider })
      : `${template.replace(/\n*$/, "\n")}\n${SUPABASE_PROVIDER_NOTE}\nPAYMENT_PROVIDER=${provider}\n`;
    ok(`${APPLY_PATHS.envExample}: PAYMENT_PROVIDER=${provider}`);
  }
  draft.write(envExample, template, "env template");
  return template;
}

/**
 * site.config.ts: the name and description, sign-in, the plans, and the
 * paid-only store disclosure.
 * @param {Stage} stage
 * @param {ApplyInput} input
 */
function stageSiteConfig({ at, draft, need, ok }, { brand, signIn, billingModel, recipe }) {
  const siteConfig = at(APPLY_PATHS.siteConfig);
  let site = need(siteConfig);
  /** @type {string[]} */
  const changed = [];
  if (brand !== null) {
    const result = applyStringFields(site, brand);
    if (result.changed.length > 0) {
      site = result.output;
      changed.push(`name "${brand.name}"`);
    }
  }
  if (signIn !== null) {
    const result = applySignInPolicy(site, signIn);
    if (result.changed) {
      site = result.output;
      changed.push(`sign-in → ${signIn}`);
    }
  }
  if (billingModel !== null) {
    const result = applyBillingModel(site, billingModel);
    if (result.changed) {
      site = result.output;
      changed.push(`plans → ${billingModel}`);
    }
  }
  // A paid-only listing must say so (CWS "Accepting Payment" policy):
  // seed the sentence prep-store-submission prints.
  if (recipe !== null) {
    const result = applyPaidDisclosure(site, recipe === "paid-only" ? PAID_DISCLOSURE : "");
    if (result.changed) {
      site = result.output;
      changed.push(`store disclosure ${recipe === "paid-only" ? "set" : "cleared"}`);
    }
  }
  if (draft.write(siteConfig, site, "site config") && changed.length > 0) ok(`site.config.ts: ${changed.join(", ")}`);
}

/**
 * The website template carries the same name, and the one-line description
 * as its hero line and its meta description. The rest of its copy is the
 * sample product's until the buyer writes their own (prep-store-submission
 * checks it). Its URL comes from the Firebase step (the Hosting site), and
 * the support address is the buyer's to set.
 * @param {Stage} stage
 * @param {{ name: string, description: string }} brand
 */
function stageSiteTemplate({ at, draft, ok }, brand) {
  const siteTemplate = at(APPLY_PATHS.siteTemplate);
  const source = draft.read(siteTemplate);
  if (source === null) return;
  const result = applyStringFields(source, {
    name: brand.name,
    tagline: brand.description,
    description: brand.description,
  });
  if (result.changed.length > 0) {
    draft.write(siteTemplate, result.output, "branding");
    ok(`${APPLY_PATHS.siteTemplate}: ${result.changed.join(", ")}`);
  }
}

/**
 * The pages the backend hosts (the checkout returns and the uninstall
 * survey), and the Supabase function's copies of the return pages as JSON
 * strings. A clone has the ones its stack owns.
 */
export const HOSTED_PAGES = [
  "backend/firebase-hosting/public/success.html",
  "backend/firebase-hosting/public/cancel.html",
  "backend/firebase-hosting/public/portal.html",
  "backend/firebase-hosting/public/uninstall.html",
  "backend/supabase/functions/api/return-pages.ts",
];

/**
 * A hosted page with the product's name in its brand line
 * (`<span class="brand-name">`) and after the `·` in its title.
 * @param {string} source
 * @param {string} name
 * @param {{ json?: boolean }} [options] json: the HTML sits in JSON strings (return-pages.ts)
 */
export function brandHostedPage(source, name, { json = false } = {}) {
  const html = name.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const text = json ? JSON.stringify(html).slice(1, -1) : html;
  return source
    .replace(/(class=\\?"brand-name\\?">)[^<]*(<\/span>)/g, (_, open, close) => `${open}${text}${close}`)
    .replace(/(<title>[^<]*? · )[^<]*(<\/title>)/g, (_, open, close) => `${open}${text}${close}`);
}

/**
 * The hosted pages carry the product's name, so a customer back from
 * checkout sees whose page it is.
 * @param {Stage} stage
 * @param {string} name
 */
function stageHostedPages({ at, draft, ok }, name) {
  /** @type {string[]} */
  const branded = [];
  for (const page of HOSTED_PAGES) {
    const path = at(page);
    const source = draft.read(path);
    if (source === null) continue;
    if (draft.write(path, brandHostedPage(source, name, { json: page.endsWith(".ts") }), "branding"))
      branded.push(page);
  }
  if (branded.length > 0) ok(`branded the hosted pages: ${branded.join(", ")}`);
}

/**
 * The website's picture of Chrome's install prompt shows the on-page demo's
 * site-access line. Without the demo the extension asks for no access to
 * websites, and the prompt shows none.
 * @param {Stage} stage
 */
function stageInstallWarning({ at, draft, ok }) {
  const siteTemplate = at(APPLY_PATHS.siteTemplate);
  const source = draft.read(siteTemplate);
  if (source === null) return;
  const result = applyStringFields(source, { installWarning: "" });
  if (result.changed.length > 0) {
    draft.write(siteTemplate, result.output, "install prompt");
    ok(`${APPLY_PATHS.siteTemplate}: installWarning cleared (no access to websites)`);
  }
}

/**
 * The color palette. The extension's stylesheet and the website's (when the
 * site is kept) import the palette file; the pages that cannot import it
 * get its colors written into their marked values.
 * @param {Stage} stage
 * @param {string} palette
 */
function stagePalette({ at, draft, need, ok }, palette) {
  /** @param {string} file @param {() => string} transform */
  const inFile = (file, transform) => {
    try {
      return transform();
    } catch (error) {
      throw new Error(`${file}: ${error instanceof Error ? error.message : error}`, { cause: error });
    }
  };
  for (const file of PALETTE_FILES) {
    const path = at(file);
    const source = file === APPLY_PATHS.extensionCss ? need(path) : draft.read(path);
    if (source === null) continue;
    const output = inFile(file, () => applyPalette(source, palette).output);
    if (draft.write(path, output, "color palette")) ok(`${file}: palette → ${palette}`);
  }
  const themes = readThemes(need(at(paletteFile(palette))));
  /** @type {string[]} */
  const recolored = [];
  for (const page of PALETTE_PAGES) {
    const path = at(page.path);
    const source = draft.read(path);
    if (source === null) continue;
    const output = inFile(page.path, () => (page.embedded ? recolorEmbedded : recolor)(source, themes).output);
    if (draft.write(path, output, "color palette")) recolored.push(page.path);
  }
  if (recolored.length > 0) ok(`recolored for ${palette}: ${recolored.join(", ")}`);
}

/**
 * The Firebase stack's provider, in the backend env template that
 * `cp .env.example .env` carries into deploys.
 * @param {Stage} stage
 * @param {string} provider
 */
function stageBackendProvider({ at, draft, ok }, provider) {
  const path = at(APPLY_PATHS.backendEnvExample);
  const source = draft.read(path);
  if (source === null) return;
  if (draft.write(path, setEnv(source, { PAYMENT_PROVIDER: provider }), "payment provider"))
    ok(`${APPLY_PATHS.backendEnvExample}: PAYMENT_PROVIDER=${provider}`);
}

/**
 * The paywall recipe in paywall.config.ts.
 * @param {Stage} stage
 * @param {string} recipe
 */
function stageRecipe({ at, draft, need, ok, warn }, recipe) {
  const paywallConfig = at(APPLY_PATHS.paywallConfig);
  const result = applyRecipe(need(paywallConfig), recipe);
  if (draft.write(paywallConfig, result.output, "paywall recipe"))
    ok(`paywall.config.ts: ${result.previous ?? "custom"} → ${recipe}`);
  // The recipe rewrites the two demo features by name. Features the buyer
  // renamed or added keep their values, so say which part changed.
  if (result.missing.length > 0) {
    const gone = result.missing.map((id) => `"${id}"`).join(" and ");
    warn(
      `paywall.config.ts: ${recipe} set trial and prompt; your own features keep their values ` +
        `(${gone} ${result.missing.length > 1 ? "are" : "is"} gone), so set those by hand: ${DOCS}/guides/paywall/#the-recipes`,
    );
  }
}

/**
 * apps/extension/.env from the pruned template, when there is none. Its
 * TODO values come from the backend setup, so the wizard does not ask.
 * @param {Stage} stage
 * @param {string} template
 */
function stageEnvFile({ at, draft, ok }, template) {
  const env = at(APPLY_PATHS.env);
  if (draft.read(env) !== null) return;
  draft.write(env, template, "new");
  ok("apps/extension/.env written");
}

/**
 * A committed public key fixes the extension ID, so the Google redirect URI
 * is known now instead of after the first load in Chrome.
 * @param {Stage} stage
 */
function stageExtensionKey({ root, draft, ok, warn }) {
  const key = ensureExtensionKey(root, { writeFile: (path, content) => draft.write(path, content, "new") });
  if (key.id !== null) {
    if (key.created) ok(KEY_WRITTEN);
  } else if (key.reason === "invalid") {
    warn(`${KEY_FILE} is not a public key; fix it, or delete it and rerun for a new one`);
  }
}

/** The kit's own Firefox add-on id, which every clone would share until the wizard replaces it. */
export const KIT_FIREFOX_ID = "extension@extensionstart.com";

/**
 * A Firefox add-on id of the clone's own. AMO refuses an id another add-on
 * already has, and the id cannot change after the first upload, so the
 * kit's placeholder gives way to a GUID once; a rerun keeps it.
 * @param {Stage} stage
 */
function stageFirefoxId({ at, draft, ok }) {
  const wxt = at(APPLY_PATHS.wxtConfig);
  const source = draft.read(wxt);
  if (source === null || !source.includes(`id: "${KIT_FIREFOX_ID}"`)) return;
  const id = `{${randomUUID()}}`;
  draft.write(wxt, source.replace(`id: "${KIT_FIREFOX_ID}"`, `id: "${id}"`), "Firefox add-on id");
  ok(`${APPLY_PATHS.wxtConfig}: Firefox add-on id ${id} (permanent once uploaded to AMO)`);
}

// The final sweep reads the buyer-facing trees and the root files that carry
// markers. tooling/ is left out: the wizard's own code and tests mention
// markers as data.
const SWEEP_ROOTS = ["apps", "packages", "backend", ".github/workflows", ".claude/commands"];
const SWEEP_FILES = ["AGENTS.md", "README.md", ".gitignore", ".prettierignore", "pnpm-workspace.yaml"];
const SWEEP_EXTS = new Set([
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".css",
  ".html",
  ".astro",
  ".yml",
  ".yaml",
  ".md",
]);
/** Files whose comments start with `#`, by extension and by name. */
const HASH_COMMENT_EXTS = new Set([".yml", ".yaml"]);
const HASH_COMMENT_FILES = new Set([".gitignore", ".prettierignore"]);

/**
 * The header of a generated copy: the `// GENERATED by <generator> …` line,
 * the `// Source of truth: …` line under it, and the blank line after.
 */
const GENERATED_HEADER = /^\/\/ GENERATED by (\S+).*\n(?:\/\/ Source of truth:.*\n)?(?:\n)?/;

/**
 * Drop the header of a generated copy whose generator is gone. The copy is
 * plain source from now on, and "do not edit, edit the source of truth"
 * would send the buyer to files the clone no longer has.
 * @param {string} source
 * @param {(generator: string) => boolean} isGone gets the generator's repo-relative path
 */
export function stripOrphanedHeader(source, isGone) {
  const match = GENERATED_HEADER.exec(source);
  return match && isGone(match[1]) ? source.slice(match[0].length) : source;
}

/**
 * The last pass over every kept source file: generated copies of deleted
 * generators lose their header, and with `markers` every remaining
 * `module:*` marker comment goes, its code kept. module.json manifests stay:
 * they are small and describe themselves.
 * @param {string} root
 * @param {Draft} draft
 * @param {{ markers: boolean }} options
 */
function sweep(root, draft, { markers }) {
  const isGone = (/** @type {string} */ generator) => draft.isDeleted(join(root, generator));
  /** @param {string} path */
  const sweepFile = (path) => {
    const source = draft.read(path);
    if (source === null) return;
    const unheaded = stripOrphanedHeader(source, isGone);
    if (unheaded !== source) draft.write(path, unheaded, "generated header");
    if (markers && unheaded.includes("module:")) {
      const hashComments = HASH_COMMENT_EXTS.has(extname(path)) || HASH_COMMENT_FILES.has(basename(path));
      draft.write(path, stripAllMarkers(unheaded, { hashComments }).output, "marker comments");
    }
  };
  /** @param {string} dir */
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (draft.isDeleted(path)) continue;
      if (entry.isDirectory()) {
        if (walkable(path)) walk(path);
        continue;
      }
      if (SWEEP_EXTS.has(extname(entry.name))) sweepFile(path);
    }
  };
  for (const top of SWEEP_ROOTS) {
    const abs = join(root, top);
    if (existsSync(abs) && !draft.isDeleted(abs)) walk(abs);
  }
  for (const file of SWEEP_FILES) {
    const abs = join(root, file);
    if (existsSync(abs) && !draft.isDeleted(abs)) sweepFile(abs);
  }
}
