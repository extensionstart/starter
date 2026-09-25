import test from "node:test";
import assert from "node:assert/strict";
import { hasEnv, parseEnvLine, readEnv, setEnv, unsetEnv } from "../lib/env-file.js";

const TEMPLATE = `# Auth
WXT_GOOGLE_OAUTH_CLIENT_ID= # TODO: <client-id>.apps.googleusercontent.com

# Firebase — hosting origin for the offscreen sign-in fallback.
WXT_FIREBASE_HOSTING_URL= # TODO: https://<your-project-id>.firebaseapp.com

WXT_API_URL= # TODO: <functions-url>/api
WXT_PREMIUM=true # TODO: 'true' to enable premium features
WXT_QUOTED="a # not a comment"

#PAYMENT_PROVIDER=stripe
`;

test("parseEnvLine: active lines, the #NAME= slot, and prose", () => {
  assert.deepEqual(parseEnvLine("WXT_API_URL=x # hint"), { name: "WXT_API_URL", commented: false, raw: "x # hint" });
  assert.deepEqual(parseEnvLine("#PAYMENT_PROVIDER=stripe"), {
    name: "PAYMENT_PROVIDER",
    commented: true,
    raw: "stripe",
  });
  assert.deepEqual(parseEnvLine("WXT_BACKEND=supabase\r"), { name: "WXT_BACKEND", commented: false, raw: "supabase" });
  assert.equal(parseEnvLine("# Firebase: https://us-central1-<project-id>.cloudfunctions.net/api"), null);
  assert.equal(parseEnvLine("# NAME=value is prose, not a slot"), null);
  assert.equal(parseEnvLine(""), null);
});

test("readEnv: the active value, trailing comment and quotes removed; slots and missing vars are null", () => {
  assert.equal(readEnv(TEMPLATE, "WXT_PREMIUM"), "true");
  assert.equal(readEnv(TEMPLATE, "WXT_GOOGLE_OAUTH_CLIENT_ID"), "", "a TODO hint is not a value");
  assert.equal(readEnv(TEMPLATE, "WXT_QUOTED"), "a # not a comment");
  assert.equal(readEnv(TEMPLATE, "PAYMENT_PROVIDER"), null, "a commented-out slot is not set");
  assert.equal(readEnv(TEMPLATE, "NOPE"), null);
  assert.equal(readEnv("WXT_BACKEND=supabase\r\nX=1\r\n", "WXT_BACKEND"), "supabase");
});

test("hasEnv: an active line or a commented-out slot", () => {
  assert.equal(hasEnv(TEMPLATE, "WXT_API_URL"), true);
  assert.equal(hasEnv(TEMPLATE, "PAYMENT_PROVIDER"), true);
  assert.equal(hasEnv(TEMPLATE, "POLAR_SANDBOX"), false);
});

test("setEnv: fills TODO lines in place, preserves comments and other vars", () => {
  const out = setEnv(TEMPLATE, {
    WXT_FIREBASE_HOSTING_URL: "https://my-proj.firebaseapp.com",
    WXT_API_URL: "https://us-central1-my-proj.cloudfunctions.net/api",
  });
  assert.match(out, /^WXT_FIREBASE_HOSTING_URL=https:\/\/my-proj\.firebaseapp\.com$/m);
  assert.match(out, /^WXT_API_URL=https:\/\/us-central1-my-proj\.cloudfunctions\.net\/api$/m);
  assert.match(out, /^# Firebase — hosting origin/m);
  assert.match(out, /^WXT_PREMIUM=true # TODO/m, "an untouched var keeps its hint");
  assert.match(out, /^WXT_GOOGLE_OAUTH_CLIENT_ID= # TODO/m);
});

test("setEnv: updates real values, takes the commented slot, appends the rest after a blank line", () => {
  const first = setEnv(TEMPLATE, { WXT_API_URL: "https://old.test/api" });
  const second = setEnv(first, {
    WXT_API_URL: "https://new.test/api",
    PAYMENT_PROVIDER: "polar",
    NEW_VAR: "x",
    SKIPPED: null,
  });
  assert.match(second, /^WXT_API_URL=https:\/\/new\.test\/api$/m);
  assert.ok(!second.includes("old.test"));
  assert.match(second, /^PAYMENT_PROVIDER=polar$/m);
  assert.ok(!second.includes("#PAYMENT_PROVIDER"), "the slot became the active line");
  assert.ok(second.endsWith("\n\nNEW_VAR=x\n"));
  assert.ok(!second.includes("SKIPPED"));
  assert.equal(setEnv("", { A: "1" }), "A=1\n", "an empty file gets no leading blank line");
});

test("setEnv: keeps Windows line endings", () => {
  assert.equal(setEnv("A=1\r\nB=2\r\n", { A: "3" }), "A=3\r\nB=2\r\n");
});

test("unsetEnv: comments out active lines only", () => {
  const out = unsetEnv("BILLING_DISABLED=true\n#POLAR_SANDBOX=true\nOTHER=1\n", ["BILLING_DISABLED", "POLAR_SANDBOX"]);
  assert.equal(out, "#BILLING_DISABLED=true\n#POLAR_SANDBOX=true\nOTHER=1\n");
});
