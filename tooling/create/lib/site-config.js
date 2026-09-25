/**
 * Field edits of the config sources the wizard rebrands:
 * apps/extension/site.config.ts (the extension's single rebrand point) and
 * apps/site/src/site.ts. Pure text transforms (unit tested in
 * test/site-config.test.js), plus one guarded read of site.config.ts for
 * the setup steps.
 *
 * A field is a line-leading `key: "value"`: only the first line-leading
 * occurrence of a key counts, so inline entries such as
 * `{ lookupKey: "x", name: "Monthly" }` are never read or written.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

export const SITE_CONFIG = "apps/extension/site.config.ts";

/** @param {string} value */
const escape = (value) => value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');

/**
 * The value of a line-leading `key: "value"` field (escapes resolved), or
 * null.
 * @param {string} source
 * @param {string} key
 */
export function readStringField(source, key) {
  const match = new RegExp(`\\n\\s*${key}:\\s*"((?:[^"\\\\]|\\\\.)*)"`).exec(source);
  return match ? match[1].replace(/\\(.)/g, "$1") : null;
}

/**
 * A field of the clone's apps/extension/site.config.ts, or null when the
 * file or the field is missing.
 * @param {string} root repo root
 * @param {string} key
 */
export function readSiteField(root, key) {
  try {
    return readStringField(readFileSync(join(root, SITE_CONFIG), "utf8"), key);
  } catch {
    return null;
  }
}

/**
 * Set line-leading string fields. null/undefined values are skipped; a
 * key the source does not carry is skipped too.
 * @param {string} source
 * @param {Record<string, string | null | undefined>} fields
 * @returns {{ output: string, changed: string[] }} changed = keys whose value changed
 */
export function applyStringFields(source, fields) {
  let output = source;
  /** @type {string[]} */
  const changed = [];
  for (const [key, value] of Object.entries(fields)) {
    if (value === null || value === undefined) continue;
    const escaped = escape(value);
    const match = new RegExp(`(\\n\\s*${key}:\\s*")((?:[^"\\\\]|\\\\.)*)(")`).exec(output);
    if (!match || match[2] === escaped) continue;
    output = output.slice(0, match.index) + match[1] + escaped + match[3] + output.slice(match.index + match[0].length);
    changed.push(key);
  }
  return { output, changed };
}

/** The kit's own addresses: its demo ships them, a buyer's extension must not. */
export const KIT_ADDRESS_RE = /extensionstart\.com/;

/** The first screen a signed-out user sees (`auth.signIn` in site.config.ts). */
export const SIGN_IN_POLICIES = {
  "when-needed": { hint: "guest first; sign-in on checkout and on features that need an account" },
  "first-screen": { hint: "the sign-in form is the first screen" },
};

/**
 * Set `auth.signIn` in site.config.ts.
 * @param {string} source content of apps/extension/site.config.ts
 * @param {string} policy key of SIGN_IN_POLICIES
 * @returns {{ output: string, changed: boolean }}
 */
export function applySignInPolicy(source, policy) {
  if (!SIGN_IN_POLICIES[policy]) {
    throw new Error(`Unknown sign-in policy "${policy}". Valid: ${Object.keys(SIGN_IN_POLICIES).join(", ")}`);
  }
  const line = /^(\s*signIn:\s*)"[^"]*"/m;
  if (!line.test(source)) throw new Error("`signIn:` not found in site.config.ts");
  const output = source.replace(line, `$1"${policy}"`);
  return { output, changed: output !== source };
}
