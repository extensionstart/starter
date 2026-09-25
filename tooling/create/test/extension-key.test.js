import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ensureExtensionKey,
  extensionIdFromPublicKey,
  generatePublicKey,
  KEY_FILE,
  normalizePublicKey,
  redirectUri,
} from "../lib/extension-key.js";

// A key and the ID real Chromium assigned when an unpacked extension carried
// it as the manifest `key` (verified with Playwright, 2026-09-14).
const CHROME_KEY =
  "MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAwv+EiicGdE35LysB9ve8HLN+QiVOiL1tKhUAMemBoD3wQ391dZ9oKlCtuRUp23eveN2Qlq0snmo6IdQxoEZ10OzuE1ulrGDBHrI5Kc8xFomEoJVUW4TADiNtvypNRUdRUTJLTGnEpoBSWaesZsE47i8uxrSIFfwAFdesVddJ8GfU61Np7snQ/1zB2rcbB330bMoR3mf30etsJGV2uZFwwSG2DS/Cg7sWCnpbrjvIt9gFCch/1PnJ25eFLuKPleth+oaq2lq8fOPuHkeI4XyvmCiXIwH2RodTu1bZM6LSwus0RMA337eLfrGNwneaTcw4De7rd1kM/D2OrIJ4OTZNDwIDAQAB";
const CHROME_ID = "fahmbmpkleggaokmciomnjbhdmebiphb";

/** A throwaway repo root with apps/extension present. */
function fakeRoot() {
  const root = mkdtempSync(join(tmpdir(), "extkey-"));
  mkdirSync(join(root, "apps/extension"), { recursive: true });
  return root;
}

test("extensionIdFromPublicKey: matches the ID Chrome assigns", () => {
  assert.equal(extensionIdFromPublicKey(CHROME_KEY), CHROME_ID);
});

test("redirectUri: the chromiumapp.org form Google expects, trailing slash included", () => {
  assert.equal(redirectUri(CHROME_ID), `https://${CHROME_ID}.chromiumapp.org/`);
});

test("normalizePublicKey: accepts one-line base64 and a pasted PEM block", () => {
  assert.equal(normalizePublicKey(`${CHROME_KEY}\n`), CHROME_KEY);
  const pem = `-----BEGIN PUBLIC KEY-----\n${CHROME_KEY.match(/.{1,64}/g).join("\n")}\n-----END PUBLIC KEY-----\n`;
  assert.equal(normalizePublicKey(pem), CHROME_KEY);
});

test("normalizePublicKey: rejects what is not an RSA public key", () => {
  assert.equal(normalizePublicKey(""), null);
  assert.equal(normalizePublicKey("not a key"), null);
  assert.equal(normalizePublicKey("QUJDRA=="), null);
});

test("generatePublicKey: a valid key with a 32-letter a-p ID", () => {
  const key = generatePublicKey();
  assert.equal(normalizePublicKey(key), key);
  assert.match(extensionIdFromPublicKey(key), /^[a-p]{32}$/);
});

test("ensureExtensionKey: creates the key once, then reads the same ID back", () => {
  const root = fakeRoot();
  const first = ensureExtensionKey(root, { generate: () => CHROME_KEY });
  assert.deepEqual(first, { id: CHROME_ID, created: true });
  assert.equal(readFileSync(join(root, KEY_FILE), "utf8"), `${CHROME_KEY}\n`);
  const again = ensureExtensionKey(root, { generate: () => assert.fail("must not regenerate") });
  assert.deepEqual(again, { id: CHROME_ID, created: false });
});

test("ensureExtensionKey: never replaces a key the buyer pasted (the store's, as PEM)", () => {
  const root = fakeRoot();
  writeFileSync(join(root, KEY_FILE), `-----BEGIN PUBLIC KEY-----\n${CHROME_KEY}\n-----END PUBLIC KEY-----\n`);
  assert.deepEqual(ensureExtensionKey(root, { generate: () => assert.fail("must not regenerate") }), {
    id: CHROME_ID,
    created: false,
  });
});

test("ensureExtensionKey: an unreadable key is reported, not overwritten", () => {
  const root = fakeRoot();
  writeFileSync(join(root, KEY_FILE), "garbage\n");
  assert.deepEqual(ensureExtensionKey(root), { id: null, reason: "invalid" });
  assert.equal(readFileSync(join(root, KEY_FILE), "utf8"), "garbage\n");
});

test("ensureExtensionKey: a tree without the extension writes nothing", () => {
  const bare = mkdtempSync(join(tmpdir(), "extkey-bare-"));
  assert.deepEqual(ensureExtensionKey(bare), { id: null, reason: "no-extension" });
  assert.ok(!existsSync(join(bare, KEY_FILE)));
});
