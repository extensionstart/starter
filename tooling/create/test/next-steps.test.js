import assert from "node:assert/strict";
import { test } from "node:test";

import { nextSteps } from "../lib/next-steps.js";

const base = {
  backend: /** @type {"firebase" | "supabase"} */ ("firebase"),
  firebaseCli: { installed: true, email: "a@b.c" },
  firebase: null,
  supabase: null,
  billingKept: true,
  provider: "stripe",
  payments: null,
};

test("nextSteps: a step that never ran names what it needs; a finished run lists only pnpm dev", () => {
  assert.match(
    nextSteps({ ...base, firebaseCli: { installed: false, email: null } })[1],
    /npm i -g firebase-tools && firebase login --reauth.*pnpm create extstart --firebase/,
  );
  const loggedOut = nextSteps({ ...base, firebaseCli: { installed: true, email: null } })[1];
  assert.match(loggedOut, /firebase login --reauth/);
  assert.doesNotMatch(loggedOut, /npm i -g/);
  assert.match(nextSteps({ ...base, backend: "supabase" })[1], /pnpm create extstart --supabase/);
  const done = nextSteps({ ...base, firebase: { ok: true, projectId: "p" }, payments: { ok: true, doctor: true } });
  assert.equal(done.length, 1);
  assert.match(done[0], /^pnpm dev/);
});

test("nextSteps: a Firebase step without its database names the console page and the re-run, and payments wait", () => {
  const steps = nextSteps({ ...base, firebase: { ok: false, projectId: "my-proj", reason: "no-database" } });
  assert.match(
    steps[1],
    /https:\/\/console\.firebase\.google\.com\/project\/my-proj\/firestore.*pnpm create extstart --firebase/,
  );
  assert.match(steps[2], /stripe.*pnpm create extstart --payments-setup/);
  assert.match(
    nextSteps({ ...base, firebase: { ok: false, reason: "cli-error" } })[1],
    /pnpm create extstart --firebase/,
  );
});

test("nextSteps: a Supabase step with its schema or API missing names the project and the re-run", () => {
  const supabase = { ...base, backend: /** @type {const} */ ("supabase") };
  assert.match(
    nextSteps({ ...supabase, supabase: { ok: false, ref: "abc", reason: "schema-failed" } })[1],
    /\babc\b.*schema.*pnpm create extstart --supabase/,
  );
  assert.match(
    nextSteps({ ...supabase, supabase: { ok: false, ref: "abc", reason: "deploy-failed" } })[1],
    /\babc\b.*API/,
  );
  assert.match(
    nextSteps({ ...supabase, supabase: { ok: false, reason: "no-token" } })[1],
    /pnpm create extstart --supabase/,
  );
});

test("nextSteps: payments that ran name what is still red", () => {
  const red = nextSteps({ ...base, firebase: { ok: true, projectId: "p" }, payments: { ok: true, doctor: false } });
  assert.match(red[1], /stripe.*pnpm run doctor/);
  assert.equal(red.length, 2);
});

test("nextSteps: billing off and the payments command follow the clone's stack and provider", () => {
  assert.match(nextSteps({ ...base, billingKept: false })[2], /BILLING_DISABLED=true.*backend\/functions\/\.env$/);
  assert.match(
    nextSteps({ ...base, backend: "supabase", supabase: { ok: true, ref: "abc" }, billingKept: false })[1],
    /cd backend && supabase secrets set BILLING_DISABLED=true$/,
  );
  assert.match(
    nextSteps({ ...base, backend: "supabase", supabase: { ok: true, ref: "abc" }, provider: "polar" })[1],
    /pnpm create extstart --payments-setup --payments polar\b/,
  );
});

test("nextSteps: rules a new project refused are named only when no payments deploy ships them", () => {
  const refused = { ...base, firebase: { ok: true, projectId: "p", rules: false } };
  assert.doesNotMatch(nextSteps(refused).join("\n"), /firestore:rules/, "the payments step deploys them");
  assert.match(nextSteps({ ...refused, billingKept: false }).join("\n"), /firebase deploy --only firestore:rules/);
});

test("nextSteps: a clone that never installed starts with pnpm install, before pnpm dev", () => {
  const steps = nextSteps({ ...base, installed: false });
  assert.match(steps[0], /^pnpm install && pnpm format\b/);
  assert.match(steps[1], /^pnpm dev\b/);
  assert.match(nextSteps({ ...base, installed: true })[0], /^pnpm dev\b/);
  assert.match(nextSteps(base)[0], /^pnpm dev\b/, "unknown counts as installed");
});
