/**
 * A fixed extension ID before the first build.
 *
 * Chrome derives an unpacked extension's ID from its folder path unless the
 * manifest carries a `key` (a public key); then the ID is a hash of that key
 * and the same on every machine. The wizard writes a new public key to
 * apps/extension/extension-public-key.txt (committed: it is public, and a
 * shared key gives the whole team one ID), so it can print the exact Google
 * OAuth redirect URI up front. The private half is never saved, because
 * nothing in the kit signs with it. wxt.config.ts adds the key to unpacked
 * builds and leaves it out of store zips, where the store assigns the ID.
 */
import { createHash, createPublicKey, generateKeyPairSync } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export const KEY_FILE = "apps/extension/extension-public-key.txt";

/** What a run that created the key says about it. */
export const KEY_WRITTEN = `${KEY_FILE} written (commit it: one extension ID for every clone)`;

/**
 * The key as the manifest wants it: base64 DER on one line. Accepts that
 * form or a pasted PEM block (the store dashboard's "View public key").
 * @param {string} text
 * @returns {string | null} null when it is not an RSA public key
 */
export function normalizePublicKey(text) {
  const base64 = text.replace(/-----(BEGIN|END) PUBLIC KEY-----/g, "").replace(/\s+/g, "");
  if (base64 === "" || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) return null;
  try {
    const key = createPublicKey({ key: Buffer.from(base64, "base64"), format: "der", type: "spki" });
    return key.asymmetricKeyType === "rsa" ? base64 : null;
  } catch {
    return null;
  }
}

/**
 * Chrome's rule: SHA-256 of the DER key, first 32 hex digits, each digit
 * 0-f mapped to a-p.
 * @param {string} base64 normalized public key
 */
export function extensionIdFromPublicKey(base64) {
  const hex = createHash("sha256").update(Buffer.from(base64, "base64")).digest("hex").slice(0, 32);
  return [...hex].map((digit) => String.fromCharCode(97 + Number.parseInt(digit, 16))).join("");
}

/** @param {string} id */
export const redirectUri = (id) => `https://${id}.chromiumapp.org/`;

/** A new 2048-bit RSA public key, base64 DER. */
export function generatePublicKey() {
  const { publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  return publicKey.export({ type: "spki", format: "der" }).toString("base64");
}

/**
 * Read the committed key, or create it when there is none. An existing key
 * is never replaced: swapping it changes the ID, which the buyer does on
 * purpose (with the store's key, at publish time).
 * @param {string} root repo root
 * @param {{ generate?: () => string, writeFile?: (path: string, content: string) => unknown }} [opts]
 *   writeFile: where a new key goes (the apply phase stages it in its draft)
 * @returns {{ id: string, created: boolean, reason?: undefined } | { id: null, created?: undefined, reason: "invalid" | "no-extension" }}
 */
export function ensureExtensionKey(root, { generate = generatePublicKey, writeFile = writeFileSync } = {}) {
  const path = join(root, KEY_FILE);
  if (existsSync(path)) {
    const key = normalizePublicKey(readFileSync(path, "utf8"));
    return key === null ? { id: null, reason: "invalid" } : { id: extensionIdFromPublicKey(key), created: false };
  }
  if (!existsSync(dirname(path))) return { id: null, reason: "no-extension" };
  const key = generate();
  writeFile(path, `${key}\n`);
  return { id: extensionIdFromPublicKey(key), created: true };
}
