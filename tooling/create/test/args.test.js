import assert from "node:assert/strict";
import { test } from "node:test";

import { HELP, parseArgs } from "../lib/args.js";

test("parseArgs: flags, values, and the defaults an unset option keeps", () => {
  const args = parseArgs(["--yes", "--name", "My Ext", "--side-panel", "no", "--payments-setup", "--palette", "teal"]);
  assert.equal(args.yes, true);
  assert.equal(args.name, "My Ext");
  assert.equal(args.palette, "teal");
  assert.equal(args.sidePanel, "no");
  assert.equal(args.paymentsSetup, true);
  assert.equal(args.recipe, null);
  assert.equal(args.billingModel, null);
  assert.equal(args.signIn, null);
  assert.equal(parseArgs(["-h"]).help, true);
});

test("parseArgs: an unknown option or a missing value stops before anything runs", () => {
  assert.throws(() => parseArgs(["--name"]), /--name/);
  assert.throws(() => parseArgs(["--kep", "all"]), /--kep\b.*--help/);
});

test("parseArgs: every enumerated option is checked up front, whatever the run would do with it", () => {
  for (const [flag, bad, valid] of [
    ["--side-panel", "maybe", /yes, no/],
    ["--backend", "mongo", /firebase, supabase/],
    ["--payments", "square", /stripe, polar, paddle/],
    ["--billing-model", "freemium", /subscription, lifetime-only/],
    ["--recipe", "bogus", /freemium, free-trial/],
    ["--sign-in", "always", /when-needed, first-screen/],
  ]) {
    assert.throws(() => parseArgs([flag, bad]), new RegExp(`${flag}.*"${bad}".*${valid.source}`));
  }
  assert.equal(parseArgs(["--billing-model", "credits-only", "--recipe", "credits"]).billingModel, "credits-only");
  assert.equal(parseArgs(["--billing-model", "free"]).billingModel, "free");
  // A palette is a file in the clone: the name is checked here, its file by the questionnaire.
  assert.throws(() => parseArgs(["--palette", "My Colors"]), /--palette "My Colors"/);
  assert.equal(parseArgs(["--palette", "acme"]).palette, "acme");
});

test("HELP names every option parseArgs takes", () => {
  for (const flag of [
    "--palette",
    "--sign-in",
    "--side-panel",
    "--payments-setup",
    "--supabase-region",
    "--keep-markers",
    "--verbose",
  ]) {
    assert.ok(HELP.includes(flag), flag);
  }
});
