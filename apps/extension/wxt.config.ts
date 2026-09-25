import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { defineConfig, defineWebExtConfig } from "wxt";
import tailwindcss from "@tailwindcss/vite";
import { siteConfig } from "./site.config";

/**
 * Fixed extension ID. Chrome derives an unpacked extension's ID from its
 * folder path unless the manifest has a `key`; with one, every clone,
 * teammate and CI run gets the same ID, so the Google OAuth redirect URI
 * is known before the first build. The setup wizard writes this public key
 * (base64 or a pasted PEM block); at publish time, replace it with the
 * store's public key to share the store's ID. Store zips never carry it:
 * see the zip hook below.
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
 * Rem → px at build time. Inside a shadow root, rem resolves against
 * the HOST page's <html> font-size — a `html { font-size: 32px }` page
 * doubles every rem-sized utility (text-xs = .75rem → 24px). Converting to
 * px makes the shadow UI immune; the popup and side panel lose browser
 * font-size scaling, the standard extension tradeoff (page zoom still works).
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
 * Backend stack switch: `#backend` resolves to exactly one stack folder
 * (entrypoints/background/firebase or /supabase) at build time, so the
 * unused stack's SDK never enters the bundle and background listeners still
 * register synchronously. WXT_BACKEND picks the stack; unset (CI has no
 * .env), it is the stack this clone ships: firebase, or supabase once the
 * wizard pruned firebase. tsconfig.json's `#backend` path falls back the
 * same way. ExtensionStart CI builds both.
 */
const shipsStack = (name: string) => existsSync(new URL(`./entrypoints/background/${name}/index.ts`, import.meta.url));
const BACKEND =
  process.env.WXT_BACKEND === "supabase" || (process.env.WXT_BACKEND !== "firebase" && !shipsStack("firebase"))
    ? "supabase"
    : "firebase";

// See https://wxt.dev/api/config.html
export default defineConfig({
  // Auto-imports cover WXT's own APIs (browser, defineBackground, …) only.
  // The kit imports its components, hooks and utils explicitly, and
  // auto-importing them misfired: the scan read core-ext's method
  // definition `sendMessage(type) {…}` as a call and injected an import of
  // the app's utils/messaging.ts into core-ext, a cycle back into itself.
  imports: { dirsScanOptions: { fileFilter: () => false } },

  // React: Fast Refresh in `pnpm dev` (keeps component state across edits).
  modules: ["@wxt-dev/module-react"],

  vite: () => ({
    // The stack this build resolved (WXT_BACKEND may be unset), for UI copy
    // that differs by stack (components/account/ConnectBackend.tsx).
    define: { "import.meta.env.WXT_BACKEND": JSON.stringify(BACKEND) },
    plugins: [tailwindcss()],
    css: { postcss: { plugins: [remToPx] } },
    resolve: {
      alias: {
        "#backend": new URL(`./entrypoints/background/${BACKEND}/index.ts`, import.meta.url).pathname,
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
  },

  // Disable browser auto-opening: `pnpm dev` serves HMR to whatever browser
  // you loaded the unpacked extension into, instead of launching a separate
  // profile. Delete this block if you prefer WXT's auto-launched browser.
  webExt: defineWebExtConfig({
    disabled: true,
  }),

  // Define the manifest details (per-browser)
  manifest: ({ browser }) => ({
    version: "1.0.0",
    name: siteConfig.name,
    description: siteConfig.description,
    // Each permission belongs to a module (its module.json says why, for the
    // store listing); pruning the module removes it here. A permission
    // missing while its code ships leaves that chrome.* API undefined, and
    // the whole background module graph fails to evaluate (e2e catches it).
    // offscreen/sidePanel are Chromium-only APIs — Firefox rejects unknown
    // permissions at AMO lint, and Safari has neither, so both get the
    // filtered list. (Safari is otherwise unsupported — kept only so a
    // `wxt build -b safari` produces a valid manifest.)
    permissions:
      browser === "firefox" || browser === "safari"
        ? ["storage", "webNavigation", "identity", "alarms"]
        : ["storage", "offscreen", "sidePanel", "webNavigation", "identity", "alarms"],
    ...(browser === "firefox"
      ? {
          browser_specific_settings: {
            // TODO: replace with your own AMO id before signing.
            gecko: { id: "extension@extensionstart.com", strict_min_version: "115.0" },
          },
        }
      : {}),
    // Fixed extension ID for unpacked Chromium builds (see readManifestKey).
    // Firefox and Safari have no such field; their IDs come from elsewhere.
    ...(MANIFEST_KEY && browser !== "firefox" && browser !== "safari" ? { key: MANIFEST_KEY } : {}),
  }),
});
