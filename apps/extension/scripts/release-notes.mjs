/**
 * Release notes: the commits since the previous v* tag, grouped by area (the
 * text before the colon in `<area>: <what changed>`), as markdown on
 * stdout. Zero dependencies (git only).
 *
 *   node scripts/release-notes.mjs           # notes since the previous tag
 *   node scripts/release-notes.mjs v1.2.0    # notes for the range ending at v1.2.0
 *
 * Used by .github/workflows/release.yml to fill the GitHub Release body.
 * A subject without an area lands under "other".
 */
import { execFileSync } from "node:child_process";
import process from "node:process";

function git(...args) {
  // stderr is piped, not inherited, so an expected failure (`git describe`
  // in a repo with no tags yet) prints nothing.
  return execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

// The tag being released: CLI arg, else the tag pointing at HEAD, else HEAD.
const endRef = process.argv[2] ?? (git("tag", "--points-at", "HEAD", "--list", "v*").split("\n")[0] || "HEAD");

// Previous tag (the one before endRef), if any. Your clone also has the
// starter's extensionstart-* tags; those are not releases of yours.
let previousTag = "";
try {
  previousTag = git("describe", "--tags", "--abbrev=0", "--match", "v*", `${endRef}^`);
} catch {
  // The first release: no earlier tag, so the whole history is included.
}

const range = previousTag ? `${previousTag}..${endRef}` : endRef;
// The starter's own releases (they carry a Kit-Commit line) stay out.
const log = git("log", range, "--no-merges", "--invert-grep", "--grep=^Kit-Commit: ", "--pretty=format:%h%x09%s");

/** Area → its lines, in the order the areas first appear (newest first). */
const groups = new Map();
for (const entry of log.split("\n")) {
  if (!entry) continue;
  const [hash, subject = ""] = entry.split("\t");
  const [, area = "other", text = subject] = /^([^:\s]+):\s+(.*)$/.exec(subject) ?? [];
  groups.set(area, [...(groups.get(area) ?? []), `- ${text} (${hash})`]);
}

const heading = previousTag ? `Changes since ${previousTag}` : "Initial release";
const out = [`## ${heading}`, ""];
for (const [area, lines] of groups) out.push(`### ${area}`, "", ...lines, "");
if (previousTag) {
  const repo = process.env.GITHUB_REPOSITORY;
  if (repo) out.push(`**Full changelog**: https://github.com/${repo}/compare/${previousTag}...${endRef}`, "");
}

process.stdout.write(out.join("\n"));
