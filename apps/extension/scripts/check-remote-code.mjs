/**
 * The remote-code audit: scans the built output for what gets an extension
 * rejected by the stores (or compromised): dynamic code execution and
 * remotely loaded scripts. CI runs it after every build; locally, run
 * `pnpm audit:remote-code`.
 *
 * It reads the build output on purpose, so it also catches what your
 * dependencies ship. Lint covers your own source.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";

const OUTPUT_DIR = ".output";

/**
 * Whether the `eval(` at `index` is the global eval. A method of that name is
 * not: Firestore bundles a regex engine (re2js) whose prefilter has an `eval`
 * method, defined as `eval(t,n){` and called as `x.eval(t,n)`. Through the
 * global object (`globalThis.eval(`, `window.eval(`, `self.eval(`) it is the
 * global eval again.
 */
function isGlobalEval(content, index) {
  const before = content.slice(Math.max(0, index - 20), index);
  if (/\.\s*$/.test(before)) return /\b(?:globalThis|window|self|top|parent|frames)\s*\??\.\s*$/.test(before);
  return !/^eval[ \t]*\([\w$\s,]*\)[ \t]*\{/.test(content.slice(index, index + 200));
}

/**
 * [name, regex, why, test?]. Calls only: a bare reference (an SDK's
 * `typeof importScripts` check) is fine. `test` rules out a match that is
 * not the banned call.
 */
const BANNED_JS = [
  ["eval()", /\beval\s*\(/g, "dynamic code execution, which the Chrome Web Store treats as remote code", isGlobalEval],
  ["new Function()", /\bnew\s+Function\s*\(/g, "dynamic code execution"],
  ["importScripts()", /\bimportScripts\s*\(/g, "worker script loading, which must not exist in MV3 output"],
  ["document.write()", /\bdocument\.write\s*\(/g, "script injection sink"],
  ["setTimeout(string)", /\bsetTimeout\s*\(\s*["'`]/g, "implied eval"],
];

const BANNED_HTML = [
  ["remote <script src>", /<script[^>]+src\s*=\s*["']https?:/gi, "remote code is banned; bundle it"],
];

/**
 * The files of every build that can go to a store. `pnpm dev` leaves its own
 * build in `chrome-mv3-dev`: it loads scripts from the dev server, and no
 * store gets it.
 */
const builtFiles = existsSync(OUTPUT_DIR)
  ? readdirSync(OUTPUT_DIR, { recursive: true }).filter((path) => !/^[^\\/]+-dev[\\/]/.test(path))
  : [];

function lineOf(content, index) {
  return content.slice(0, index).split("\n").length;
}

const failures = [];

let scanned = 0;
for (const file of builtFiles.map((path) => join(OUTPUT_DIR, path))) {
  const isJs = file.endsWith(".js");
  const isHtml = file.endsWith(".html");
  const isManifest = file.endsWith("manifest.json");
  if (!isJs && !isHtml && !isManifest) continue;
  const content = readFileSync(file, "utf8");
  scanned++;

  if (isJs || isHtml) {
    for (const [name, regex, why, test = () => true] of isJs ? BANNED_JS : BANNED_HTML) {
      const match = [...content.matchAll(regex)].find((m) => test(content, m.index));
      if (match) failures.push(`${file}:${lineOf(content, match.index)}: ${name} (${why})`);
    }
  }

  if (isManifest) {
    const manifest = JSON.parse(content);
    const csp = JSON.stringify(manifest.content_security_policy ?? {});
    if (csp.includes("unsafe-eval")) {
      failures.push(`${file}: the CSP allows 'unsafe-eval'`);
    }
    if (/script-src[^"]*https?:\/\//.test(csp)) {
      failures.push(`${file}: the CSP script-src allows a remote host`);
    }
  }
}

if (scanned === 0) {
  console.error(`No store build found under ${OUTPUT_DIR}/: run \`pnpm zip\` first.`);
  process.exit(1);
}

if (failures.length > 0) {
  console.error(`✗ remote-code audit failed (${failures.length} finding${failures.length > 1 ? "s" : ""}):`);
  for (const failure of failures) console.error(`  ${failure}`);
  process.exit(1);
}

console.log(`✓ remote-code audit: ${scanned} files clean (no eval / new Function / remote scripts / unsafe CSP)`);
