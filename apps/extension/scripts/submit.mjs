/**
 * Store submission wrapper around `publish-browser-extension`.
 *
 * Resolves the zip paths produced by `wxt zip` (their filenames embed the
 * manifest version, e.g. `extensionstartextension-1.0.0-chrome.zip`) and
 * runs the `publish-browser-extension` CLI with one target per store whose
 * credentials are present in the environment:
 *
 *   Chrome  → CHROME_EXTENSION_ID   (+ API v2 service account or v1.1 OAuth)
 *   Firefox → FIREFOX_EXTENSION_ID  (+ FIREFOX_JWT_ISSUER / FIREFOX_JWT_SECRET)
 *   Edge    → EDGE_PRODUCT_ID       (+ EDGE_CLIENT_ID / EDGE_API_KEY)
 *
 * All credential env var names are publish-browser-extension's own
 * (`pnpm exec publish-extension --help`) — this script only picks targets
 * and zip paths; the CLI reads everything else from the env. The CLI is a
 * devDependency locked in pnpm-lock.yaml, never a fresh npx download: this
 * process holds the store credentials.
 *
 *   pnpm submit:dry   # validates credentials, uploads nothing
 *   pnpm submit       # real submission (CI runs this from release.yml)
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

/** Newest zip in .output matching a `-{suffix}.zip` tail, or null. */
function findZip(suffix) {
  let zips;
  try {
    zips = readdirSync(OUTPUT_DIR).filter((f) => f.endsWith(`-${suffix}.zip`));
  } catch {
    return null;
  }
  if (zips.length === 0) return null;
  // Multiple versions can accumulate locally — take the lexicographically
  // last (highest version). CI always starts from a clean .output.
  zips.sort();
  return join(OUTPUT_DIR, zips[zips.length - 1]);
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
        console.error("✖ Firefox target needs the sources zip — run `pnpm zip:firefox` (emits both zips).");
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
      `✖ ${target.store}: ${target.enabledBy} is set but no *-${target.zipSuffix}.zip in .output — run \`${target.zipScript}\` first.`,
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

// GitHub Actions passes unset secrets as "" — publish-browser-extension
// treats "" as a provided value, so scrub empties before spawning.
for (const [key, value] of Object.entries(process.env)) {
  if (/^(CHROME|FIREFOX|EDGE|OPERA)_/.test(key) && value?.trim() === "") {
    delete process.env[key];
  }
}

console.log(`\n${dryRun ? "Dry-run" : "Submitting"}: ${enabled.join(", ")}\n`);
const cli = fileURLToPath(import.meta.resolve("publish-browser-extension/cli"));
const result = spawnSync(process.execPath, [cli, ...cliArgs], {
  stdio: "inherit",
  env: process.env,
});
process.exit(result.status ?? 1);
