import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, defineWebExtConfig } from "wxt";
import tailwindcss from "@tailwindcss/vite";
import { siteConfig } from "./site.config";

/**
 * A fixed extension ID. Chrome derives an unpacked extension's ID from its
 * folder path unless the manifest has a `key`; with one, every clone,
 * teammate and CI run gets the same ID, so the Google OAuth redirect URI is
 * known before the first build. The setup wizard writes this public key
 * (base64 or a pasted PEM block). To share the store's ID in development,
 * replace it with the store's public key. Store zips never carry it (see the
 * zip hook below).
 */
function readManifestKey(): string | undefined {
  try {
    const text = readFileSync(new URL("./extension-public-key.txt", import.meta.url), "utf8");
    const key = text.replace(/-----(BEGIN|END) PUBLIC KEY-----/g, "").replace(/\s+/g, "");
    return key === "" ? undefined : key;
  } catch {
    return undefined;
  }
}
const MANIFEST_KEY = readManifestKey();

/**
 * Converts rem to px at build time. Inside a shadow root, rem resolves
 * against the host page's <html> font size, so a page with
 * `html { font-size: 32px }` would double every rem-sized utility. In px the
 * on-page UI is immune; the extension's own pages lose browser font-size
 * scaling, the usual extension tradeoff (page zoom still works).
 */
const remToPx = {
  postcssPlugin: "extensionstart-rem-to-px",
  Declaration(decl: { value: string }) {
    if (decl.value.includes("rem")) {
      decl.value = decl.value.replace(/(\d*\.?\d+)rem\b/g, (_match: string, n: string) => `${parseFloat(n) * 16}px`);
    }
  },
};

/**
 * The backend stack: `#backend` resolves to exactly one stack folder
 * (entrypoints/background/<stack>) at build time, so no other stack's SDK
 * enters the bundle and background listeners still register synchronously.
 * WXT_BACKEND picks the stack; unset (no .env yet), it is the first stack
 * this clone ships. tsconfig.json's `#backend` path falls back the same way.
 */
const STACKS = [
  // The default first.
  "firebase", // module:backend-firebase
  "supabase", // module:backend-supabase
] as const;
const BACKEND = STACKS.find((stack) => stack === process.env.WXT_BACKEND) ?? STACKS[0];

// See https://wxt.dev/api/config.html
export default defineConfig({
  // Auto-imports cover WXT's own APIs (browser, defineBackground, …) only.
  // The kit imports its components, hooks and utils explicitly: scanning them
  // read core-ext's method definition `sendMessage(type) {…}` as a call and
  // injected an import of utils/messaging.ts into core-ext, a cycle.
  imports: { dirsScanOptions: { fileFilter: () => false } },

  // React, with Fast Refresh in `pnpm dev` (component state survives edits).
  modules: ["@wxt-dev/module-react"],

  vite: () => ({
    // The stack this build resolved (WXT_BACKEND may be unset), for UI copy
    // that differs by stack (components/account/ConnectBackend.tsx).
    define: { "import.meta.env.WXT_BACKEND": JSON.stringify(BACKEND) },
    plugins: [tailwindcss()],
    css: { postcss: { plugins: [remToPx] } },
    resolve: {
      alias: {
        "#backend": fileURLToPath(new URL(`./entrypoints/background/${BACKEND}/index.ts`, import.meta.url)),
      },
    },
  }),

  hooks: {
    // Store zips drop the manifest `key`: a new store item rejects it, and
    // the store assigns its own ID. WXT builds before zipping, so the key
    // comes out of the built manifest right before the folder is zipped.
    "zip:extension:start": (wxt) => {
      const path = join(wxt.config.outDir, "manifest.json");
      const manifest = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
      if (!("key" in manifest)) return;
      delete manifest.key;
      writeFileSync(path, JSON.stringify(manifest));
    },
    // module:backend-firebase:start
    // Firebase's Google sign-in falls back to an offscreen document only
    // while WXT_GOOGLE_OAUTH_CLIENT_ID is unset (entrypoints/background/firebase).
    // With the client ID the fallback never runs, so the build drops its
    // permission, and the store asks you to justify one permission less.
    "build:manifestGenerated": (_wxt, manifest) => {
      if (process.env.WXT_GOOGLE_OAUTH_CLIENT_ID)
        manifest.permissions = manifest.permissions?.filter((permission) => permission !== "offscreen");
    },
    // module:backend-firebase:end
  },

  // Store zips carry the product's name and the manifest's version:
  // <name>-<version>-chrome.zip (scripts/submit.mjs picks the newest by it).
  zip: {
    name:
      siteConfig.name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "") || "extension",
    artifactTemplate: "{{name}}-{{versionName}}-{{browser}}.zip",
    sourcesTemplate: "{{name}}-{{versionName}}-sources.zip",
    // AMO reviewers rebuild from the sources zip with `pnpm install
    // --frozen-lockfile`, so it holds the whole workspace: the lockfile,
    // packages/ and tooling/ that apps/extension imports. Of the dotfiles only
    // .gitignore goes in (Tailwind skips what it lists, so the CSS matches);
    // .env and the rest stay out, and the reviewer notes carry the build values.
    sourcesRoot: fileURLToPath(new URL("../..", import.meta.url)),
    includeSources: ["**/*", "**/.gitignore"],
    excludeSources: ["**/dist/**", "**/*.zip", "**/coverage/**", "**/test-results/**", "**/playwright-report/**"],
  },

  // `pnpm dev` serves hot reload to whichever browser you loaded the
  // unpacked extension into, instead of launching a separate profile.
  // WXT launches one only when the `web-ext` package is installed, and this
  // block keeps it off even then. For WXT's auto-launched browser,
  // `pnpm add -D web-ext` and delete this block.
  webExt: defineWebExtConfig({
    disabled: true,
  }),

  manifest: ({ browser }) => {
    // Chromium browsers (Chrome, Edge). Firefox and Safari have no offscreen
    // or sidePanel API (Firefox's store rejects unknown permissions) and no
    // manifest `key`. Safari is otherwise unsupported: it is here so that
    // `wxt build -b safari` still produces a valid manifest.
    const chromium = browser !== "firefox" && browser !== "safari";
    return {
      version: "1.0.0",
      name: siteConfig.name,
      description: siteConfig.description,
      // Each permission belongs to a module, whose module.json says why (the
      // store listing's justification); pruning the module removes it here.
      // A permission missing while its code ships leaves that chrome.* API
      // undefined, and the whole background fails to start (e2e catches it).
      permissions: chromium ? ["storage", "offscreen", "sidePanel", "identity"] : ["storage", "identity"],
      ...(browser === "firefox"
        ? {
            browser_specific_settings: {
              gecko: {
                // The add-on's permanent id on AMO. The setup wizard writes a
                // unique one; change it to name@your-domain before the first
                // upload if you like, never after.
                id: "extension@extensionstart.com",
                // The first Firefox with built-in data consent, below.
                strict_min_version: "140.0",
                // What the extension sends off the device, in Firefox's data
                // types (https://extensionstart.com/docs/publishing/firefox-amo/#data-collection):
                // the account's email and its sign-in. Data a feature keeps on
                // the device needs none.
                data_collection_permissions: {
                  required: ["personallyIdentifyingInfo", "authenticationInfo"],
                  // module:billing:start
                  // The paywall's usage record (background/usage-events.ts), sent only when the user allows it.
                  optional: ["technicalAndInteraction"],
                  // module:billing:end
                },
              },
              // Firefox for Android has built-in data consent from 142.
              gecko_android: { strict_min_version: "142.0" },
            },
          }
        : {}),
      // The first Chrome with runtime.getContexts, which the background calls.
      ...(chromium ? { minimum_chrome_version: "116" } : {}),
      ...(chromium && MANIFEST_KEY ? { key: MANIFEST_KEY } : {}),
    };
  },
});
