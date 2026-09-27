/**
 * The remote-code audit: scans the built output for what gets an extension
 * rejected by the stores (or compromised): dynamic code execution and
 * remotely loaded scripts. CI runs it after every build; locally, run
 * `pnpm audit:remote-code`.
 *
 * It reads the build output on purpose, so it also catches what your
 * dependencies ship. Lint covers your own source.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";

const OUTPUT_DIR = ".output";

/** [name, regex, why]. Calls only: a bare reference (an SDK's `typeof importScripts` check) is fine. */
const BANNED_JS = [
  ["eval()", /\beval\s*\(/, "dynamic code execution, which the Chrome Web Store treats as remote code"],
  ["new Function()", /\bnew\s+Function\s*\(/, "dynamic code execution"],
  ["importScripts()", /\bimportScripts\s*\(/, "worker script loading, which must not exist in MV3 output"],
  ["document.write()", /\bdocument\.write\s*\(/, "script injection sink"],
  ["setTimeout(string)", /\bsetTimeout\s*\(\s*["'`]/, "implied eval"],
];

const BANNED_HTML = [["remote <script src>", /<script[^>]+src\s*=\s*["']https?:/i, "remote code is banned; bundle it"]];

function* walk(dir) {
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) yield* walk(path);
    else yield path;
  }
}

function lineOf(content, index) {
  return content.slice(0, index).split("\n").length;
}

const failures = [];

let scanned = 0;
for (const file of walk(OUTPUT_DIR)) {
  const isJs = file.endsWith(".js");
  const isHtml = file.endsWith(".html");
  const isManifest = file.endsWith("manifest.json");
  if (!isJs && !isHtml && !isManifest) continue;
  const content = readFileSync(file, "utf8");
  scanned++;

  if (isJs || isHtml) {
    for (const [name, regex, why] of isJs ? BANNED_JS : BANNED_HTML) {
      const match = regex.exec(content);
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
  console.error(`No build output found under ${OUTPUT_DIR}/: run \`pnpm build\` first.`);
  process.exit(1);
}

if (failures.length > 0) {
  console.error(`✗ remote-code audit failed (${failures.length} finding${failures.length > 1 ? "s" : ""}):`);
  for (const failure of failures) console.error(`  ${failure}`);
  process.exit(1);
}

console.log(`✓ remote-code audit: ${scanned} files clean (no eval / new Function / remote scripts / unsafe CSP)`);
