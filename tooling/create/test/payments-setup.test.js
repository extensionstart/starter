import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import {
  currentProvider,
  fillBackendEnv,
  isSecretManagerWarmingUp,
  readProjectId,
  resolveProvider,
  resolveStack,
  runPaymentsSetup,
  supabaseSecrets,
  trialDaysFromPaywallConfig,
  validateProviderKey,
  webhookUrl,
} from "../lib/payments-setup.js";

/* ---------------- pure ---------------- */

/** What the Firebase CLI prints, on stdout, when Secret Manager is still switching on. */
const WARMING_UP =
  "Error: Request to https://secretmanager.googleapis.com/v1/projects/my-proj/secrets had HTTP Error: 403, " +
  "Secret Manager API has not been used in project 123 before or it is disabled. If you enabled this API " +
  "recently, wait a few minutes for the action to propagate to our systems and retry.\n";

test("isSecretManagerWarmingUp: the API-still-switching-on refusal, wherever the CLI printed it; nothing else", () => {
  assert.equal(isSecretManagerWarmingUp({ output: WARMING_UP, stderr: "" }), true);
  assert.equal(isSecretManagerWarmingUp({ stderr: "SERVICE_DISABLED" }), true);
  assert.equal(isSecretManagerWarmingUp({ stderr: "Error: permission denied\n" }), false);
  assert.equal(isSecretManagerWarmingUp(new Error("firebase exited with 1")), false);
  assert.equal(isSecretManagerWarmingUp(null), false);
});

test("resolveProvider: .env, then .env.example, then stripe", () => {
  assert.equal(resolveProvider("PAYMENT_PROVIDER=polar\n", "PAYMENT_PROVIDER=paddle\n"), "polar");
  assert.equal(resolveProvider("#PAYMENT_PROVIDER=polar\n", "PAYMENT_PROVIDER=paddle\n"), "paddle");
  assert.equal(resolveProvider(null, "#PAYMENT_PROVIDER=stripe\n"), "stripe");
  assert.equal(resolveProvider(null, null), "stripe");
});

test("currentProvider: the stack's .env, then its template, else stripe", () => {
  const root = mkdtempSync(join(tmpdir(), "extstart-provider-"));
  assert.equal(currentProvider(root, "firebase"), "stripe");
  mkdirSync(join(root, "backend/functions"), { recursive: true });
  writeFileSync(join(root, "backend/functions/.env.example"), "PAYMENT_PROVIDER=paddle\n");
  assert.equal(currentProvider(root, "firebase"), "paddle");
  writeFileSync(join(root, "backend/functions/.env"), "PAYMENT_PROVIDER=polar\n");
  assert.equal(currentProvider(root, "firebase"), "polar");
  // A Supabase clone has no backend/functions: the extension env records it.
  assert.equal(currentProvider(root, "supabase"), "stripe");
  mkdirSync(join(root, "apps/extension"), { recursive: true });
  writeFileSync(join(root, "apps/extension/.env.example"), "WXT_BACKEND=supabase\nPAYMENT_PROVIDER=paddle\n");
  assert.equal(currentProvider(root, "supabase"), "paddle");
});

test("resolveStack: WXT_BACKEND decides, .env before the template, firebase by default", () => {
  assert.equal(resolveStack("WXT_BACKEND=supabase\n", "WXT_BACKEND=firebase\n"), "supabase");
  assert.equal(resolveStack("WXT_BACKEND=firebase\n", "WXT_BACKEND=supabase\n"), "firebase");
  assert.equal(resolveStack(null, "WXT_BACKEND=supabase\n"), "supabase");
  assert.equal(resolveStack(null, null), "firebase");
  assert.equal(resolveStack("WXT_PREMIUM=true\n", null), "firebase");
});

test("readProjectId: real id, placeholder, missing, corrupt", () => {
  assert.equal(readProjectId('{"projects":{"default":"my-proj"}}'), "my-proj");
  assert.equal(readProjectId('{"projects":{"default":"your-firebase-project-id"}}'), null);
  assert.equal(readProjectId(null), null);
  assert.equal(readProjectId("{nope"), null);
});

test("validateProviderKey: each provider's prefix, whitespace refused, an unknown provider named", () => {
  for (const [provider, key, problem] of [
    ["stripe", "sk_test_51Abc123DEF456", null],
    ["stripe", "pk_test_51Abc123DEF456", /Stripe/],
    ["stripe", "sk_test_51Abc 123", /whitespace/],
    ["polar", "polar_oat_abcdefgh123", null],
    ["polar", "sk_test_51Abc123DEF456", /Polar/],
    ["paddle", "pdl_sdbx_apikey_abcdefgh123", null],
    ["paddle", "pdl_ntfset_abcdefgh123", /Paddle/],
    ["square", "x", /"square"/],
  ]) {
    const result = validateProviderKey(provider, key);
    if (problem === null) assert.equal(result, null, key);
    else assert.match(result ?? "", problem, key);
  }
});

const ENV_EXAMPLE = `# return pages
BILLING_SUCCESS_URL=https://<your-project-id>.firebaseapp.com/success
BILLING_CANCEL_URL=https://<your-project-id>.firebaseapp.com/cancel
BILLING_PORTAL_RETURN_URL=https://<your-project-id>.firebaseapp.com/portal
BILLING_TRIAL_DAYS=7
#PAYMENT_PROVIDER=stripe
#POLAR_SANDBOX=true
#PADDLE_SANDBOX=true
#BILLING_DISABLED=true
`;

test("fillBackendEnv: placeholders become the project's Hosting pages; the provider line goes active", () => {
  const out = fillBackendEnv(ENV_EXAMPLE, { projectId: "my-proj", provider: "stripe", trialDays: 7 });
  for (const [name, page] of [
    ["BILLING_SUCCESS_URL", "success"],
    ["BILLING_CANCEL_URL", "cancel"],
    ["BILLING_PORTAL_RETURN_URL", "portal"],
  ])
    assert.match(out, new RegExp(`^${name}=https://my-proj\\.firebaseapp\\.com/${page}$`, "m"));
  assert.match(out, /^PAYMENT_PROVIDER=stripe$/m);
  assert.match(out, /^#POLAR_SANDBOX=true$/m, "another provider's sandbox flag is left alone");
  assert.match(out, /^BILLING_TRIAL_DAYS=7$/m);
  assert.match(out, /^# return pages$/m);
});

test("fillBackendEnv: the trial length is paywall.config.ts's card trial, whatever the template said", () => {
  for (const [source, trialDays, days] of [
    [ENV_EXAMPLE, undefined, 0],
    [ENV_EXAMPLE, 14, 14],
    ["BILLING_SUCCESS_URL=x\n", 3, 3],
  ]) {
    const out = fillBackendEnv(source, { projectId: "p", provider: "stripe", trialDays });
    assert.match(out, new RegExp(`^BILLING_TRIAL_DAYS=${days}$`, "m"));
  }
});

test("fillBackendEnv: custom URLs stay, the sandbox flag follows the answer, BILLING_DISABLED is switched off", () => {
  const source = `BILLING_SUCCESS_URL=https://acme.example.org/thanks
BILLING_CANCEL_URL=https://example.com/cancel
PAYMENT_PROVIDER=stripe
POLAR_SANDBOX=false
BILLING_DISABLED=true
`;
  const out = fillBackendEnv(source, { projectId: "my-proj", provider: "polar", sandbox: true });
  assert.match(out, /^BILLING_SUCCESS_URL=https:\/\/acme\.example\.org\/thanks$/m);
  assert.match(
    out,
    /^BILLING_CANCEL_URL=https:\/\/my-proj\.firebaseapp\.com\/cancel$/m,
    "example.com is a placeholder",
  );
  assert.match(
    out,
    /^BILLING_PORTAL_RETURN_URL=https:\/\/my-proj\.firebaseapp\.com\/portal$/m,
    "a missing URL is added",
  );
  assert.match(out, /^PAYMENT_PROVIDER=polar$/m);
  assert.match(out, /^POLAR_SANDBOX=true$/m);
  assert.match(out, /^#BILLING_DISABLED=true$/m);
  // A sandbox flag that is absent is only added when true.
  const add = (sandbox) => fillBackendEnv("BILLING_SUCCESS_URL=x\n", { projectId: "p", provider: "paddle", sandbox });
  assert.match(add(true), /^PADDLE_SANDBOX=true$/m);
  assert.ok(!add(false).includes("PADDLE_SANDBOX"));
});

test("trialDaysFromPaywallConfig: card trials only, in either key order, never from a comment", () => {
  for (const [source, days] of [
    ["trial: { days: 7, card: true },", 7],
    ["trial: {\n    card: true,\n    days: 14,\n  },", 14],
    ["trial: { days: 7 },", 0],
    ["trial: false,", 0],
    [null, 0],
    ["/** e.g. trial: { days: 7, card: true } */\n// trial: { days: 3, card: true }\ntrial: false,", 0],
  ]) {
    assert.equal(trialDaysFromPaywallConfig(source), days, String(source));
  }
});

test("supabaseSecrets: the key, the provider switch, the sandbox flag, and the card-trial length on every provider", () => {
  assert.deepEqual(supabaseSecrets("stripe", "sk_test_x", { trialDays: 7 }), [
    { name: "STRIPE_SECRET_KEY", value: "sk_test_x" },
    { name: "PAYMENT_PROVIDER", value: "stripe" },
    { name: "BILLING_TRIAL_DAYS", value: "7" },
  ]);
  assert.deepEqual(supabaseSecrets("polar", "polar_oat_x", { sandbox: true }), [
    { name: "POLAR_ACCESS_TOKEN", value: "polar_oat_x" },
    { name: "PAYMENT_PROVIDER", value: "polar" },
    { name: "POLAR_SANDBOX", value: "true" },
    { name: "BILLING_TRIAL_DAYS", value: "0" },
  ]);
});

/* ---------------- the step (fake commands and APIs, real temp files) ---------------- */

const STRIPE_KEY = "sk_test_51Abc123DEF456";
const SB_TOKEN = `sbp_${"a1b2c3d4e5".repeat(4)}`;
const SB_REF = "abcdefghijklmnopqrst";
const SB_WEBHOOK = `https://${SB_REF}.supabase.co/functions/v1/api/billing/webhook`;

/**
 * A configured clone of either stack: billing kept, the provider seeds
 * and the Stripe webhook module in backend/payments, a card trial in
 * paywall.config.ts.
 */
function clone({
  stack = "firebase",
  firebaserc = '{"projects":{"default":"my-proj"}}',
  envExample = ENV_EXAMPLE,
  ref = SB_REF,
  trial = "trial: { days: 7, card: true },",
  billing = true,
  backend = true,
} = {}) {
  const root = mkdtempSync(join(tmpdir(), "extstart-payments-"));
  const files = {
    "apps/extension/paywall.config.ts": `export default definePaywall({\n  features: {},\n  ${trial}\n  prompt: false,\n});\n`,
    ...(billing ? { "packages/core-billing/package.json": "{}" } : {}),
    ...(stack === "supabase"
      ? {
          "apps/extension/.env": `WXT_BACKEND=supabase\nWXT_SUPABASE_URL=${ref ? `https://${ref}.supabase.co` : ""}\nWXT_SUPABASE_ANON_KEY=k\n`,
        }
      : {}),
    ...(stack === "firebase" && backend
      ? {
          "backend/functions/package.json": "{}",
          "backend/functions/.firebaserc": firebaserc,
          "backend/functions/.env.example": envExample,
        }
      : {}),
  };
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(root, path, ".."), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  return root;
}

/**
 * Fakes for every seam, recording each call. `blaze` is one answer for
 * every check, or a list consumed per check (the last one repeats).
 */
function harness({
  blaze = true,
  failing = [],
  answers = {},
  webhook = "created",
  health = true,
  secretsOk = true,
  secretRefusals = 0,
} = {}) {
  const calls = {
    stored: [],
    node: [],
    scripts: [],
    confirms: [],
    secretsAsked: [],
    selects: [],
    webhook: null,
    health: null,
    sleeps: [],
  };
  let refused = 0;
  const lines = [];
  const blazeQueue = Array.isArray(blaze) ? [...blaze] : [blaze];
  const deps = {
    log: (l = "") => lines.push(l),
    env: {},
    cli: { account: () => ({ email: "a@b.c", refreshToken: "r", accessToken: "a" }) },
    api: {
      refreshAccessToken: async () => "tok",
      billingEnabled: async () => (blazeQueue.length > 1 ? blazeQueue.shift() : blazeQueue[0]),
    },
    runner: {
      secretSet: (name, value, projectId, cwd) => {
        calls.stored.push({ name, value, projectId, cwd });
        if (refused < secretRefusals) {
          refused += 1;
          throw Object.assign(new Error("firebase functions:secrets:set exited with 1"), {
            output: WARMING_UP,
            stdout: WARMING_UP,
            stderr: "",
          });
        }
        if (failing.includes("secret"))
          throw Object.assign(new Error("exit 1"), { stderr: "Error: permission denied\n" });
      },
      script: (name) => {
        calls.scripts.push(name);
        if (failing.includes(name))
          throw Object.assign(new Error(`${name} failed`), { output: `${name}: what went wrong\n` });
      },
      deployApi: () => calls.scripts.push("deployApi"),
      node: (script, cwd, env) => {
        calls.node.push({ script, cwd, env });
        if (failing.includes("seed"))
          throw Object.assign(new Error("seed failed"), { output: "seed: what went wrong\n" });
      },
    },
    supabaseApi: {
      setSecrets: async (token, ref, secrets) => {
        calls.stored.push(...secrets.map((s) => ({ ...s, token, ref })));
        return secretsOk
          ? { ok: true, status: 201, data: null }
          : { ok: false, status: 500, data: { message: "nope" } };
      },
    },
    webhooks: {
      createWebhookEndpoint: async ({ secretKey, url }) => {
        calls.webhook = { secretKey, url };
        if (webhook === "throw") throw new Error("Stripe: Invalid API Key provided");
        return webhook === "exists"
          ? { status: "exists", url }
          : { status: "created", id: "we_1", secret: "whsec_new", url };
      },
    },
    sleep: async (ms) => {
      calls.sleeps.push(ms);
    },
    fetchImpl: async (url) => {
      calls.health = url;
      return { ok: health, status: health ? 200 : 503, text: async () => JSON.stringify({ ok: health }) };
    },
    exec: () => {
      throw new Error("no keychain");
    },
    prompter: {
      ask: async () => "",
      select: async (q, _choices, fallback) => {
        calls.selects.push(fallback);
        return answers.select ?? fallback;
      },
      confirm: async (q, fallback) => {
        calls.confirms.push(q);
        return answers.confirm ?? fallback;
      },
      secret: async (q) => {
        calls.secretsAsked.push(q);
        return typeof answers.secret === "function" ? answers.secret(q) : (answers.secret ?? "");
      },
    },
  };
  return { calls, lines, deps, out: () => lines.join("\n") };
}

const names = (stored) => stored.map((s) => s.name);

test("runPaymentsSetup on Firebase: Stripe end to end: env, key, seed, webhook, deploy, doctor", async () => {
  const root = clone({ trial: "trial: { days: 14, card: true }," });
  const { calls, deps, out } = harness({ answers: { secret: STRIPE_KEY } });
  const result = await runPaymentsSetup(root, { ...deps, args: { payments: null } });
  assert.deepEqual(result, { ok: true, provider: "stripe", doctor: true });
  assert.deepEqual(calls.selects, ["stripe"], "asked for the provider, the recorded one first");
  const dir = join(root, "backend/functions");
  assert.deepEqual(calls.stored, [
    { name: "STRIPE_SECRET_KEY", value: STRIPE_KEY, projectId: "my-proj", cwd: dir },
    { name: "STRIPE_WEBHOOK_SECRET", value: "whsec_new", projectId: "my-proj", cwd: dir },
  ]);
  assert.ok(calls.node[0].script.endsWith(join("backend/payments/stripe/seed-products.mjs")));
  assert.equal(calls.node[0].env.STRIPE_SECRET_KEY, STRIPE_KEY, "the seed gets the key in its environment");
  assert.deepEqual(calls.webhook, { secretKey: STRIPE_KEY, url: webhookUrl("my-proj") });
  assert.deepEqual(calls.scripts, ["firebase:deploy", "doctor"]);
  const env = readFileSync(join(dir, ".env"), "utf8");
  assert.match(env, /^BILLING_SUCCESS_URL=https:\/\/my-proj\.firebaseapp\.com\/success$/m);
  assert.match(env, /^BILLING_TRIAL_DAYS=14$/m, "the card trial the config asks for, not the template's 7");
  assert.ok(!out().includes(STRIPE_KEY) && !out().includes("whsec_new"), "nothing secret is logged");
  assert.ok(out().includes("sk_test_…F456"), "the key, masked");
  assert.deepEqual(calls.confirms, [], "Stripe has no sandbox question");
});

test("runPaymentsSetup on Firebase: not on Blaze → the upgrade link, and Yes checks again until the plan is on", async () => {
  const { calls, deps, out } = harness({ blaze: [false, false, true], answers: { secret: STRIPE_KEY } });
  const result = await runPaymentsSetup(clone(), { ...deps, args: { payments: null } });
  assert.deepEqual(result, { ok: true, provider: "stripe", doctor: true });
  assert.equal(calls.confirms.length, 2, "asked after each check that came back off");
  assert.match(out(), /console\.firebase\.google\.com\/project\/my-proj\/usage\/details/);
});

test("runPaymentsSetup on Firebase: a plan that cannot be read after the wait is said so, never reported as on", async () => {
  const { deps, out } = harness({ blaze: [false, null], answers: { secret: STRIPE_KEY } });
  let minted = 0;
  deps.api.refreshAccessToken = async () => `tok${++minted}`;
  const result = await runPaymentsSetup(clone(), { ...deps, args: { payments: null } });
  assert.equal(minted, 2, "a fresh token for the re-check: the wait can outlast the first one");
  assert.match(out(), /firebase login --reauth/);
  assert.deepEqual(result, { ok: true, provider: "stripe", doctor: true }, "the deploy is the real check");
});

test("runPaymentsSetup on Firebase: not on Blaze, No at the wait or headless → for later, nothing asked or stored", async () => {
  for (const [prompted, env] of [
    [true, {}],
    [false, { STRIPE_SECRET_KEY: STRIPE_KEY }],
  ]) {
    const { calls, deps, out } = harness({ blaze: false, answers: { confirm: false } });
    if (!prompted) deps.prompter = null;
    const result = await runPaymentsSetup(clone(), { ...deps, env, args: { payments: null } });
    assert.deepEqual(result, { ok: false, reason: "no-blaze" });
    assert.deepEqual([calls.stored, calls.node, calls.scripts, calls.secretsAsked], [[], [], [], []]);
    assert.match(out(), /usage\/details/);
    assert.match(out(), /pnpm create extstart --payments-setup/);
  }
});

test("runPaymentsSetup on Firebase: after the Firebase step deployed the website, the deploy is the API alone", async () => {
  const { calls, deps } = harness({ answers: { secret: STRIPE_KEY } });
  const result = await runPaymentsSetup(clone(), { ...deps, args: { payments: null }, hostingDeployed: true });
  assert.deepEqual(result, { ok: true, provider: "stripe", doctor: true });
  assert.deepEqual(calls.scripts, ["deployApi", "doctor"]);
});

test("runPaymentsSetup: headless takes the key from the environment; no key or a malformed one stops before anything is stored", async () => {
  const headless = harness();
  headless.deps.prompter = null;
  const env = { STRIPE_SECRET_KEY: STRIPE_KEY };
  assert.equal((await runPaymentsSetup(clone(), { ...headless.deps, env, args: { payments: null } })).ok, true);
  assert.ok(headless.lines.some((l) => l.includes("$STRIPE_SECRET_KEY") && l.includes("sk_test_…F456")));
  for (const [key, reason] of [
    ["", "no-key"],
    ["pk_test_51Abc123DEF456", "bad-key"],
  ]) {
    const { calls, deps } = harness({ answers: { secret: key } });
    assert.deepEqual(await runPaymentsSetup(clone(), { ...deps, args: { payments: null } }), { ok: false, reason });
    assert.deepEqual(calls.stored, []);
  }
});

test("runPaymentsSetup on Firebase: a failed seed stops before the webhook and the deploy, and shows what it said", async () => {
  const { calls, lines, deps } = harness({ failing: ["seed"], answers: { secret: STRIPE_KEY } });
  const result = await runPaymentsSetup(clone(), { ...deps, args: { payments: null } });
  assert.deepEqual(result, { ok: false, reason: "seed-failed" });
  assert.equal(calls.webhook, null);
  assert.deepEqual(calls.scripts, []);
  assert.ok(lines.includes("    seed: what went wrong"), "what the seed printed, only because it failed");
  assert.match(lines.join("\n"), /pnpm create extstart --payments-setup/);
});

test("runPaymentsSetup on Firebase: a key Secret Manager refuses stops with its reason; a red doctor is still a deployed setup", async () => {
  const refused = harness({ failing: ["secret"], answers: { secret: STRIPE_KEY } });
  assert.deepEqual(await runPaymentsSetup(clone(), { ...refused.deps, args: { payments: null } }), {
    ok: false,
    reason: "secret-failed",
  });
  assert.match(refused.out(), /permission denied/);
  assert.deepEqual(refused.calls.sleeps, [], "a refusal other than switching on fails at once");
  const red = harness({ failing: ["doctor"], answers: { secret: STRIPE_KEY } });
  assert.deepEqual(await runPaymentsSetup(clone(), { ...red.deps, args: { payments: null } }), {
    ok: true,
    provider: "stripe",
    doctor: false,
  });
});

test("runPaymentsSetup on Firebase: a new project's Secret Manager still switching on: the key is retried quietly until it lands", async () => {
  const { calls, deps, out } = harness({ secretRefusals: 2, answers: { secret: STRIPE_KEY } });
  const result = await runPaymentsSetup(clone(), { ...deps, args: { payments: null } });
  assert.deepEqual(result, { ok: true, provider: "stripe", doctor: true });
  assert.equal(names(calls.stored).filter((name) => name === "STRIPE_SECRET_KEY").length, 3);
  assert.equal(calls.sleeps.length, 2, "one pause before each retry");
  assert.ok(!out().includes("has not been used"), "the retries say nothing");
});

test("runPaymentsSetup on Firebase: Secret Manager still off after the waits: stops with Google's reason from stdout", async () => {
  const { calls, deps, out } = harness({ secretRefusals: 99, answers: { secret: STRIPE_KEY } });
  const result = await runPaymentsSetup(clone(), { ...deps, args: { payments: null } });
  assert.deepEqual(result, { ok: false, reason: "secret-failed" });
  const waited = calls.sleeps.reduce((sum, ms) => sum + ms, 0);
  assert.ok(waited >= 60_000 && waited <= 180_000, `waited ${waited}ms, about two minutes`);
  assert.match(out(), /Secret Manager API has not been used/, "the CLI's own reason, not its exit line");
});

test("runPaymentsSetup on Firebase: Polar: sandbox question, dashboard webhook with the URL printed, pasted secret stored", async () => {
  const root = clone({ envExample: ENV_EXAMPLE.replace("#PAYMENT_PROVIDER=stripe", "PAYMENT_PROVIDER=polar") });
  const secret = (q) => (/webhook/i.test(q) ? "whsec_pasted" : "polar_oat_abcdefgh123");
  const { calls, deps, out } = harness({ answers: { secret } });
  const result = await runPaymentsSetup(root, { ...deps, args: { payments: null } });
  assert.deepEqual(result, { ok: true, provider: "polar", doctor: true });
  assert.deepEqual(calls.selects, ["polar"], "the recorded provider first");
  assert.equal(calls.confirms.length, 1, "asked about the sandbox");
  assert.match(readFileSync(join(root, "backend/functions/.env"), "utf8"), /^POLAR_SANDBOX=true$/m);
  assert.equal(calls.node[0].env.POLAR_SANDBOX, "true");
  assert.equal(calls.webhook, null, "Polar's webhook is a dashboard step");
  assert.deepEqual(names(calls.stored), ["POLAR_ACCESS_TOKEN", "POLAR_WEBHOOK_SECRET"]);
  assert.ok(out().includes(webhookUrl("my-proj")));
});

test("runPaymentsSetup: no billing, no Firebase backend, or no project → nothing runs, and the step says which", async () => {
  for (const [root, reason, said] of [
    [clone({ billing: false }), "no-billing", /billing/],
    [clone({ backend: false }), "no-backend", /backend\/functions/],
    [clone({ firebaserc: '{"projects":{"default":"your-firebase-project-id"}}' }), "no-project", /--firebase/],
    [clone({ stack: "supabase", ref: "" }), "no-project", /--supabase/],
  ]) {
    const { calls, deps, out } = harness();
    assert.deepEqual(await runPaymentsSetup(root, { ...deps, args: { payments: "stripe" } }), { ok: false, reason });
    assert.deepEqual([calls.stored, calls.node, calls.scripts], [[], [], []]);
    assert.match(out(), said);
  }
});

test("runPaymentsSetup on Supabase: Stripe end to end with the project step's token: secrets, seed, webhook, health", async () => {
  const root = clone({ stack: "supabase" });
  const { calls, deps, out } = harness({ answers: { secret: STRIPE_KEY } });
  const result = await runPaymentsSetup(root, { ...deps, args: { payments: null }, supabaseToken: SB_TOKEN });
  assert.deepEqual(result, { ok: true, provider: "stripe", doctor: true });
  assert.deepEqual(calls.selects, ["stripe"]);
  assert.deepEqual(calls.stored, [
    { name: "STRIPE_SECRET_KEY", value: STRIPE_KEY, token: SB_TOKEN, ref: SB_REF },
    { name: "PAYMENT_PROVIDER", value: "stripe", token: SB_TOKEN, ref: SB_REF },
    { name: "BILLING_TRIAL_DAYS", value: "7", token: SB_TOKEN, ref: SB_REF },
    { name: "STRIPE_WEBHOOK_SECRET", value: "whsec_new", token: SB_TOKEN, ref: SB_REF },
  ]);
  assert.ok(calls.node[0].script.endsWith(join("backend/payments/stripe/seed-products.mjs")));
  assert.equal(calls.node[0].cwd, root);
  assert.equal(calls.node[0].env.STRIPE_SECRET_KEY, STRIPE_KEY);
  assert.deepEqual(calls.webhook, { secretKey: STRIPE_KEY, url: SB_WEBHOOK });
  assert.equal(calls.health, `https://${SB_REF}.supabase.co/functions/v1/api/health`);
  assert.deepEqual(calls.scripts, [], "nothing to deploy");
  const text = out();
  assert.ok(![STRIPE_KEY, "whsec_new", SB_TOKEN].some((secret) => text.includes(secret)), "nothing secret is logged");
  assert.match(text, /sk_test_…F456/);
  assert.match(text, /we_1/);
  assert.match(
    readFileSync(join(root, "apps/extension/.env"), "utf8"),
    /^PAYMENT_PROVIDER=stripe$/m,
    "for the next run",
  );
});

test("runPaymentsSetup on Supabase: without the project step's token it uses SUPABASE_ACCESS_TOKEN, and headless without any stops", async () => {
  const root = clone({ stack: "supabase" });
  const withEnv = harness({ answers: { secret: STRIPE_KEY } });
  const env = { SUPABASE_ACCESS_TOKEN: SB_TOKEN };
  assert.equal((await runPaymentsSetup(root, { ...withEnv.deps, env, args: { payments: "stripe" } })).ok, true);
  assert.equal(withEnv.calls.stored[0].token, SB_TOKEN);
  const none = harness();
  none.deps.prompter = null;
  const stopped = await runPaymentsSetup(root, {
    ...none.deps,
    env: { STRIPE_SECRET_KEY: STRIPE_KEY },
    args: { payments: "stripe" },
  });
  assert.deepEqual(stopped, { ok: false, reason: "no-token" });
  assert.deepEqual(none.calls.stored, []);
  assert.match(none.out(), /supabase login/);
});

test("runPaymentsSetup on Supabase: Polar: sandbox flag stored, dashboard URL printed, pasted webhook secret stored, the card trial goes to the seed", async () => {
  const secret = (q) => (/webhook/i.test(q) ? "whsec_pasted" : "polar_oat_abcdefgh123");
  const { calls, deps, out } = harness({ answers: { secret } });
  const root = clone({ stack: "supabase" });
  const result = await runPaymentsSetup(root, { ...deps, args: { payments: "polar" }, supabaseToken: SB_TOKEN });
  assert.deepEqual(result, { ok: true, provider: "polar", doctor: true });
  assert.equal(calls.confirms.length, 1, "asked about the sandbox");
  assert.deepEqual(
    calls.stored.map(({ name, value }) => ({ name, value })),
    [
      { name: "POLAR_ACCESS_TOKEN", value: "polar_oat_abcdefgh123" },
      { name: "PAYMENT_PROVIDER", value: "polar" },
      { name: "POLAR_SANDBOX", value: "true" },
      { name: "BILLING_TRIAL_DAYS", value: "7" },
      { name: "POLAR_WEBHOOK_SECRET", value: "whsec_pasted" },
    ],
  );
  assert.equal(calls.node[0].env.POLAR_SANDBOX, "true");
  assert.equal(
    calls.node[0].env.BILLING_TRIAL_DAYS,
    "7",
    "Polar's trial is product config: the seed puts it on the plans",
  );
  assert.equal(calls.webhook, null, "Polar's webhook is a dashboard step");
  assert.ok(out().includes(SB_WEBHOOK));
});

test("runPaymentsSetup on Supabase: an existing webhook stores nothing and says how to rotate; Stripe refusing stops", async () => {
  const root = clone({ stack: "supabase" });
  const exists = harness({ webhook: "exists", answers: { secret: STRIPE_KEY } });
  const run = (h) => runPaymentsSetup(root, { ...h.deps, args: { payments: "stripe" }, supabaseToken: SB_TOKEN });
  assert.deepEqual(await run(exists), { ok: true, provider: "stripe", doctor: true });
  assert.ok(!names(exists.calls.stored).includes("STRIPE_WEBHOOK_SECRET"), "no webhook secret to store");
  assert.ok(exists.out().includes(SB_WEBHOOK));
  const refused = harness({ webhook: "throw", answers: { secret: STRIPE_KEY } });
  assert.deepEqual(await run(refused), { ok: false, reason: "webhook-failed" });
  assert.match(refused.out(), /Invalid API Key provided/);
});

test("runPaymentsSetup on Supabase: a silent API is still a stored setup, naming the deploy; a refused secret stops before the seed", async () => {
  const root = clone({ stack: "supabase" });
  const silent = harness({ health: false, answers: { secret: STRIPE_KEY } });
  const run = (h) => runPaymentsSetup(root, { ...h.deps, args: { payments: "stripe" }, supabaseToken: SB_TOKEN });
  assert.deepEqual(await run(silent), { ok: true, provider: "stripe", doctor: false });
  assert.match(silent.out(), /pnpm create extstart --supabase/);
  const refused = harness({ secretsOk: false, answers: { secret: STRIPE_KEY } });
  assert.deepEqual(await run(refused), { ok: false, reason: "secret-failed" });
  assert.deepEqual(refused.calls.node, []);
  assert.match(refused.out(), /HTTP 500: nope/);
});

test("runPaymentsSetup on Supabase: headless without --payments uses the provider the clone records", async () => {
  const root = clone({ stack: "supabase" });
  writeFileSync(join(root, "apps/extension/.env.example"), "WXT_BACKEND=supabase\nPAYMENT_PROVIDER=polar\n");
  const { calls, deps } = harness();
  deps.prompter = null;
  const env = { POLAR_ACCESS_TOKEN: "polar_oat_abcdefgh123" };
  const result = await runPaymentsSetup(root, { ...deps, env, args: { payments: null }, supabaseToken: SB_TOKEN });
  assert.deepEqual(result, { ok: true, provider: "polar", doctor: true });
  assert.deepEqual(names(calls.stored), [
    "POLAR_ACCESS_TOKEN",
    "PAYMENT_PROVIDER",
    "POLAR_SANDBOX",
    "BILLING_TRIAL_DAYS",
  ]);
  assert.match(readFileSync(join(root, "apps/extension/.env"), "utf8"), /^PAYMENT_PROVIDER=polar$/m);
});
