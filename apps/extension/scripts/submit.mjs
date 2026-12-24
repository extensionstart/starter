/**
 * Submits the store zips with `publish-browser-extension`.
 *
 * Finds the zips `wxt zip` produced (named after the product and the manifest
 * version, e.g. `my-extension-1.0.0-chrome.zip`) and runs the CLI with one
 * target per store whose credentials are in the environment, or in the
 * gitignored `.env.submit` that `pnpm exec publish-extension init` writes:
 *
 *   Chrome  → CHROME_EXTENSION_ID   (+ CHROME_PUBLISHER_ID and the service account's email and key)
 *   Firefox → FIREFOX_EXTENSION_ID  (+ FIREFOX_JWT_ISSUER / FIREFOX_JWT_SECRET)
 *   Edge    → EDGE_PRODUCT_ID       (+ EDGE_CLIENT_ID / EDGE_API_KEY)
 *
 * The credential variable names are the CLI's own
 * (`pnpm exec publish-extension --help`); this script only picks the targets
 * and zip paths, and the CLI reads the rest from the environment. The CLI is
 * a devDependency locked in pnpm-lock.yaml, never a fresh npx download,
 * because this process holds the store credentials.
 *
 *   pnpm submit:dry   # validates credentials, uploads nothing
 *   pnpm submit       # real submission (CI runs this from publish-to-stores.yml)
 *
 * Full runbook: .claude/commands/prep-store-submission.md (Release pipeline).
 */
import { readdirSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import process from "node:process";

const OUTPUT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..", ".output");
const dryRun = process.argv.includes("--dry-run");

/** The version in a zip's name, as numbers: `my-ext-1.0.10-chrome.zip` → [1, 0, 10]. */
function versionOf(file) {
  return (/-(\d+(?:\.\d+)*)-[a-z]+\.zip$/.exec(file)?.[1] ?? "0").split(".").map(Number);
}

/** Orders versions numerically, so 1.0.10 comes after 1.0.9. */
function compareVersions(a, b) {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

/** The zip with the highest version among `files` that end in `-{suffix}.zip`, or null. */
function newestZip(files, suffix) {
  const zips = files.filter((f) => f.endsWith(`-${suffix}.zip`));
  if (zips.length === 0) return null;
  return zips.reduce((best, file) => (compareVersions(versionOf(file), versionOf(best)) > 0 ? file : best));
}

/** Newest zip in .output matching a `-{suffix}.zip` tail, or null. */
function findZip(suffix) {
  // Several versions can pile up locally; CI always starts from a clean .output.
  let files;
  try {
    files = readdirSync(OUTPUT_DIR);
  } catch {
    return null;
  }
  const zip = newestZip(files, suffix);
  return zip === null ? null : join(OUTPUT_DIR, zip);
}

/** Non-empty env value (GitHub Actions passes unset secrets as ""). */
function env(name) {
  const value = process.env[name];
  return value && value.trim() !== "" ? value : undefined;
}

const targets = [
  {
    store: "Chrome Web Store",
    enabledBy: "CHROME_EXTENSION_ID",
    zipSuffix: "chrome",
    zipScript: "pnpm zip",
    args: (zip) => ["--chrome-zip", zip],
  },
  {
    store: "Firefox Add-ons (AMO)",
    enabledBy: "FIREFOX_EXTENSION_ID",
    zipSuffix: "firefox",
    zipScript: "pnpm zip:firefox",
    args: (zip) => {
      // AMO requires the sources zip (wxt zip -b firefox emits both).
      const sources = findZip("sources");
      if (!sources) {
        console.error("✖ The Firefox target needs the sources zip: run `pnpm zip:firefox` (it writes both zips).");
        process.exit(1);
      }
      return ["--firefox-zip", zip, "--firefox-sources-zip", sources];
    },
  },
  {
    store: "Microsoft Edge Add-ons",
    enabledBy: "EDGE_PRODUCT_ID",
    zipSuffix: "edge",
    zipScript: "pnpm zip:edge",
    args: (zip) => ["--edge-zip", zip],
  },
];

const cliArgs = [];
const enabled = [];
for (const target of targets) {
  if (!env(target.enabledBy)) {
    console.log(`- ${target.store}: skipped (${target.enabledBy} not set)`);
    continue;
  }
  const zip = findZip(target.zipSuffix);
  if (!zip) {
    console.error(
      `✖ ${target.store}: ${target.enabledBy} is set but .output has no *-${target.zipSuffix}.zip: run \`${target.zipScript}\` first.`,
    );
    process.exit(1);
  }
  console.log(`- ${target.store}: ${zip}`);
  cliArgs.push(...target.args(zip));
  enabled.push(target.store);
}

if (enabled.length === 0) {
  console.error(
    "✖ No store credentials found. Set at least one of CHROME_EXTENSION_ID, " +
      "FIREFOX_EXTENSION_ID, EDGE_PRODUCT_ID (see .claude/commands/prep-store-submission.md).",
  );
  process.exit(1);
}
if (dryRun) cliArgs.push("--dry-run");

// GitHub Actions passes unset secrets as "", which publish-browser-extension
// treats as a value, so empty ones are removed before it starts.
for (const [key, value] of Object.entries(process.env)) {
  if (/^(CHROME|FIREFOX|EDGE|OPERA)_/.test(key) && value?.trim() === "") {
    delete process.env[key];
  }
}

// Chrome's API v2. Without this the CLI still picks v1.1, which Google
// switched off on October 15, 2026.
process.env.CHROME_API_VERSION ??= "v2";

console.log(`\n${dryRun ? "Dry-run" : "Submitting"}: ${enabled.join(", ")}\n`);
const cli = fileURLToPath(import.meta.resolve("publish-browser-extension/cli"));
const result = spawnSync(process.execPath, [cli, ...cliArgs], {
  stdio: "inherit",
  env: process.env,
});
process.exit(result.status ?? 1);
