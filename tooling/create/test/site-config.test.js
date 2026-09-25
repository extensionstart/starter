import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  applySignInPolicy,
  applyStringFields,
  KIT_ADDRESS_RE,
  readSiteField,
  readStringField,
} from "../lib/site-config.js";

test("applyStringFields: swaps the name/description literals, escaping quotes", () => {
  const src =
    'export const siteConfig = {\n  name: "ExtensionStart",\n  description: "Old",\n  urls: { docs: "x" },\n};\n';
  const { output, changed } = applyStringFields(src, { name: 'My "Quoted" Ext', description: "New one" });
  assert.deepEqual(changed, ["name", "description"]);
  assert.match(output, /name: "My \\"Quoted\\" Ext",/);
  assert.match(output, /description: "New one",/);
  assert.match(output, /urls: \{ docs: "x" \}/);
});

test("readStringField: resolves escapes, so the value round-trips through applyStringFields", () => {
  const src = 'export const siteConfig = {\n  name: "Acme \\"Pro\\" \\\\ Co",\n};\n';
  assert.equal(readStringField(src, "name"), 'Acme "Pro" \\ Co');
  assert.deepEqual(
    applyStringFields(src, { name: readStringField(src, "name") }).changed,
    [],
    "the read value writes back unchanged",
  );
  assert.equal(readStringField(src, "missing"), null);
});

test("readSiteField: a field of the clone's site.config.ts; null without the file", () => {
  const root = mkdtempSync(join(tmpdir(), "extstart-site-"));
  try {
    assert.equal(readSiteField(root, "name"), null);
    mkdirSync(join(root, "apps/extension"), { recursive: true });
    writeFileSync(
      join(root, "apps/extension/site.config.ts"),
      'export const siteConfig = {\n  name: "Acme Ext",\n};\n',
    );
    assert.equal(readSiteField(root, "name"), "Acme Ext");
    assert.equal(readSiteField(root, "description"), null);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("applySignInPolicy: swaps only the auth.signIn literal, keeping the type cast", () => {
  const src = 'export const siteConfig = {\n  auth: {\n    signIn: "when-needed" as SignInPolicy,\n  },\n};\n';
  const first = applySignInPolicy(src, "first-screen");
  assert.equal(first.changed, true);
  assert.match(first.output, /^ {4}signIn: "first-screen" as SignInPolicy,$/m);
  assert.equal(applySignInPolicy(first.output, "when-needed").output, src);
  assert.equal(applySignInPolicy(src, "when-needed").changed, false);
});

test("applySignInPolicy: rejects unknown policies and a missing slot", () => {
  assert.throws(() => applySignInPolicy('signIn: "when-needed"', "always"), /when-needed, first-screen/);
  assert.throws(() => applySignInPolicy("export const siteConfig = {};", "first-screen"), /signIn/);
});

test("the real site.config.ts carries the auth.signIn slot", () => {
  const real = join(dirname(fileURLToPath(import.meta.url)), "../../../apps/extension/site.config.ts");
  if (!existsSync(real)) return;
  assert.doesNotThrow(() => applySignInPolicy(readFileSync(real, "utf8"), "when-needed"));
});

test("applyStringFields: sets line-leading fields, leaves inline entries and missing keys alone", () => {
  const src = [
    "export const siteConfig = {",
    '  name: "ExtensionStart",',
    '  supportEmail: "support@extensionstart.com",',
    "  urls: {",
    '    docs: "https://extensionstart.com/docs",',
    '    privacy: "https://extensionstart.com/privacy",',
    "  },",
    '  plans: [{ lookupKey: "premium_monthly", name: "Monthly" }],',
    "};",
  ].join("\n");
  const { output, changed } = applyStringFields(src, {
    docs: "https://acme.test/help/",
    privacy: "https://acme.test/privacy/",
    supportEmail: "help@acme.test",
    storeListing: "https://example.com", // absent: skipped
    name: null, // null: skipped
  });
  assert.deepEqual(changed, ["docs", "privacy", "supportEmail"]);
  assert.equal(readStringField(output, "docs"), "https://acme.test/help/");
  assert.equal(readStringField(output, "privacy"), "https://acme.test/privacy/");
  assert.equal(readStringField(output, "supportEmail"), "help@acme.test");
  assert.equal(readStringField(output, "name"), "ExtensionStart");
  assert.match(output, /name: "Monthly" \}/, "inline plan name untouched");
  assert.deepEqual(applyStringFields(output, { docs: "https://acme.test/help/" }).changed, [], "same value: no change");
  assert.equal(readStringField(applyStringFields(src, { name: 'Acme "Pro"' }).output, "name"), 'Acme "Pro"');
});

test("the kit's own site.config.ts ships ExtensionStart addresses KIT_ADDRESS_RE recognizes", () => {
  const kit = readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), "../../../apps/extension/site.config.ts"),
    "utf8",
  );
  for (const key of ["docs", "privacy", "supportEmail"]) {
    const value = readStringField(kit, key);
    assert.ok(value !== null, `site.config.ts has a line-leading ${key} field`);
    assert.match(value, KIT_ADDRESS_RE, `${key} is the kit's own address`);
  }
});
