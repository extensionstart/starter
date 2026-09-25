import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { extensionIdFromPublicKey, generatePublicKey, KEY_FILE, redirectUri } from "../lib/extension-key.js";
import {
  applySchema,
  authCallbackUrl,
  buildChecklist,
  buildDeployForm,
  configureAuth,
  RESET_EMAIL,
  DEFAULT_REGION,
  deployApi,
  deriveEnvValues,
  FUNCTION_REMOTE_PREFIX,
  generateDbPassword,
  listFunctionFiles,
  listMigrations,
  mergeAllowList,
  parseMigrationFile,
  pendingMigrations,
  pickAnonKey,
  readCliToken,
  refFromEnv,
  runSupabaseSetup,
  supabasePreflight,
  validateAccessToken,
  validateProjectName,
  validateProjectRef,
  validateRegion,
  verifyJwtFromConfig,
  waitForProject,
} from "../lib/supabase-setup.js";

const TOKEN = `sbp_${"a1b2c3d4e5".repeat(4)}`;
const REF = "abcdefghijklmnopqrst";
const DASHBOARD = `supabase.com/dashboard/project/${REF}`;

/* ---------------- pure ---------------- */

test("validators: the token, the project ref, the project name, the region, each refusal with its reason", () => {
  for (const [validate, value, problem] of [
    [validateAccessToken, TOKEN, null],
    [validateAccessToken, `sbp_oauth_${"0".repeat(40)}`, null],
    [validateAccessToken, `sbp_v0_${"f".repeat(40)}`, null],
    [validateAccessToken, "", /No token/],
    [validateAccessToken, `${TOKEN} `, /whitespace/],
    [validateAccessToken, "sbp_short", /40 hex/],
    [validateAccessToken, `sk_${"a".repeat(40)}`, /sbp_/],
    [validateProjectRef, REF, null],
    [validateProjectRef, "abc", /20 lowercase/],
    [validateProjectRef, "ABCDEFGHIJKLMNOPQRST", /20 lowercase/],
    [validateProjectName, "My Ext", null],
    [validateProjectName, "   ", /name/],
    [validateProjectName, "x".repeat(65), /64/],
    [validateRegion, DEFAULT_REGION, null],
    [validateRegion, "eu-central-1", null],
    [validateRegion, "mars-1", /mars-1/],
  ]) {
    const result = validate(value);
    if (problem === null) assert.equal(result, null, value);
    else assert.match(result ?? "", problem, value);
  }
});

test("deriveEnvValues: stack switch, project URL, deterministic function URL", () => {
  assert.deepEqual(deriveEnvValues(REF), {
    WXT_BACKEND: "supabase",
    WXT_SUPABASE_URL: `https://${REF}.supabase.co`,
    WXT_API_URL: `https://${REF}.supabase.co/functions/v1/api`,
  });
  assert.equal(authCallbackUrl(REF), `https://${REF}.supabase.co/auth/v1/callback`);
});

test("pickAnonKey: publishable first, legacy anon second, else null", () => {
  const keys = [
    { name: "anon", type: "legacy", api_key: "eyJ-anon" },
    { name: "service_role", type: "legacy", api_key: "eyJ-service" },
    { name: "default", type: "publishable", api_key: "sb_publishable_1" },
  ];
  assert.equal(pickAnonKey(keys), "sb_publishable_1");
  assert.equal(pickAnonKey(keys.slice(0, 2)), "eyJ-anon");
  assert.equal(pickAnonKey([{ name: "service_role", type: "legacy", api_key: "x" }]), null);
  assert.equal(pickAnonKey([{ name: "default", type: "publishable" }]), null, "no api_key without reveal");
  assert.equal(pickAnonKey({ message: "unauthorized" }), null);
});

test("refFromEnv: reads the ref back out of WXT_SUPABASE_URL", () => {
  assert.equal(refFromEnv(`WXT_SUPABASE_URL=https://${REF}.supabase.co\n`), REF);
  assert.equal(refFromEnv(`WXT_SUPABASE_URL=https://${REF}.supabase.co/\n`), REF);
  assert.equal(refFromEnv("WXT_SUPABASE_URL= # https://<project-ref>.supabase.co\n"), null);
  assert.equal(refFromEnv(null), null);
});

test("mergeAllowList: adds once, keeps and trims what is there", () => {
  assert.equal(mergeAllowList(null, "https://a.chromiumapp.org/"), "https://a.chromiumapp.org/");
  assert.equal(
    mergeAllowList("https://x.example, https://a.chromiumapp.org/", "https://a.chromiumapp.org/"),
    "https://x.example,https://a.chromiumapp.org/",
  );
  assert.equal(
    mergeAllowList("https://x.example", "https://a.chromiumapp.org/"),
    "https://x.example,https://a.chromiumapp.org/",
  );
});

test("generateDbPassword: 32 letters and digits from the random source", () => {
  const source = (n) => Buffer.from(Array.from({ length: n }, (_, i) => i * 7));
  const pw = generateDbPassword(source);
  assert.match(pw, /^[A-Za-z0-9]{32}$/);
  assert.equal(pw, generateDbPassword(source), "deterministic for a fixed source");
});

/* ---------------- repo files ---------------- */

function makeRepo({ anonymous = true, withKey = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), "extstart-supabase-"));
  mkdirSync(join(root, "apps/extension"), { recursive: true });
  writeFileSync(
    join(root, "apps/extension/.env.example"),
    `# stack\nWXT_BACKEND=firebase\nWXT_SUPABASE_URL= # https://<project-ref>.supabase.co\nWXT_SUPABASE_ANON_KEY=\nWXT_API_URL=\nWXT_ANONYMOUS_AUTH=${anonymous}\n`,
  );
  writeFileSync(
    join(root, "apps/extension/site.config.ts"),
    'export const siteConfig = {\n  name: "Acme Ext",\n  description: "d",\n};\n',
  );
  let extensionId = null;
  if (withKey) {
    const key = generatePublicKey();
    writeFileSync(join(root, KEY_FILE), `${key}\n`);
    extensionId = extensionIdFromPublicKey(key);
  }
  mkdirSync(join(root, "backend/supabase/migrations"), { recursive: true });
  writeFileSync(
    join(root, "backend/supabase/migrations/20260824000000_extensionstart_core.sql"),
    "create table public.customers (uid text primary key);\n",
  );
  writeFileSync(
    join(root, "backend/supabase/migrations/20260901000000_second.sql"),
    "create table public.other (id text primary key);\n",
  );
  writeFileSync(join(root, "backend/supabase/migrations/README.md"), "not a migration\n");
  mkdirSync(join(root, "backend/supabase/functions/api/core"), { recursive: true });
  writeFileSync(
    join(root, "backend/supabase/functions/api/index.ts"),
    'import { x } from "./core/types.ts";\nDeno.serve(() => new Response(String(x)));\n',
  );
  writeFileSync(join(root, "backend/supabase/functions/api/core/types.ts"), "export const x = 1;\n");
  writeFileSync(join(root, "backend/supabase/functions/api/.DS_Store"), "junk");
  writeFileSync(join(root, "backend/supabase/functions/api/notes.md"), "not source");
  writeFileSync(
    join(root, "backend/supabase/config.toml"),
    'project_id = "extensionstart"\n\n[functions.api]\nverify_jwt = false\n',
  );
  return { root, extensionId };
}

test("parseMigrationFile / listMigrations / pendingMigrations", () => {
  assert.deepEqual(parseMigrationFile("20260824000000_extensionstart_core.sql"), {
    version: "20260824000000",
    name: "extensionstart_core",
  });
  assert.equal(parseMigrationFile("notes.sql"), null);
  const { root } = makeRepo();
  const local = listMigrations(root);
  assert.deepEqual(
    local.map((m) => m.version),
    ["20260824000000", "20260901000000"],
    "sorted, README ignored",
  );
  assert.deepEqual(
    pendingMigrations(local, [{ version: "20260824000000", name: "extensionstart_core" }]).map((m) => m.version),
    ["20260901000000"],
  );
  assert.equal(pendingMigrations(local, []).length, 2);
  assert.equal(
    pendingMigrations(local, [{ version: 20260824000000 }, { version: "20260901000000" }]).length,
    0,
    "numeric versions compare too",
  );
});

test("listFunctionFiles: source files only, named as the CLI uploads them", () => {
  const { root } = makeRepo();
  const files = listFunctionFiles(root);
  assert.deepEqual(
    files.map((f) => f.remote),
    [`${FUNCTION_REMOTE_PREFIX}/core/types.ts`, `${FUNCTION_REMOTE_PREFIX}/index.ts`],
  );
  assert.ok(files.every((f) => f.path.endsWith(".ts")));
});

test("verifyJwtFromConfig: the kit's false, an explicit true, and nothing", () => {
  assert.equal(verifyJwtFromConfig('project_id = "x"\n\n[functions.api]\nverify_jwt = false\n'), false);
  assert.equal(verifyJwtFromConfig("[functions.api]\nverify_jwt = true\n"), true);
  assert.equal(
    verifyJwtFromConfig("[functions.other]\nverify_jwt = true\n\n[functions.api]\n"),
    false,
    "another function's setting does not leak",
  );
});

test("buildDeployForm: one metadata field and one file part per source file, CLI names", async () => {
  const { root } = makeRepo();
  const files = listFunctionFiles(root);
  const form = buildDeployForm(files, { verifyJwt: false });
  assert.deepEqual(JSON.parse(String(form.get("metadata"))), {
    name: "api",
    entrypoint_path: `${FUNCTION_REMOTE_PREFIX}/index.ts`,
    verify_jwt: false,
  });
  const parts = form.getAll("file");
  assert.deepEqual(
    parts.map((p) => p.name),
    files.map((f) => f.remote),
  );
  assert.match(await parts[1].text(), /Deno\.serve/);
});

/* ---------------- checklist ---------------- */

/** The numbers of a checklist's steps. */
const stepsOf = (lines) => lines.filter((line) => /^ {2}\d {2}/.test(line));
const GOOGLE_CLOUD = /console\.cloud\.google\.com\/apis\/credentials/;
const API_KEYS = new RegExp(`${DASHBOARD}/settings/api-keys`);
const URL_CONFIG = new RegExp(`${DASHBOARD}/auth/url-configuration`);

test("buildChecklist: the callback URL carries the ref, the redirect URI the extension id; done steps drop out", () => {
  const all = buildChecklist(REF, { extensionId: "abcdefghijklmnopabcdefghijklmnop" });
  const text = all.join("\n");
  assert.equal(stepsOf(all).length, 3);
  for (const link of [GOOGLE_CLOUD, API_KEYS, URL_CONFIG]) assert.match(text, link);
  assert.match(text, new RegExp(`https://${REF}\\.supabase\\.co/auth/v1/callback`));
  assert.match(text, /https:\/\/abcdefghijklmnopabcdefghijklmnop\.chromiumapp\.org\//);
  const googleOnly = buildChecklist(REF, { state: { anonKeyInEnv: true, redirectAllowed: true } });
  assert.equal(stepsOf(googleOnly).length, 1);
  assert.match(googleOnly.join("\n"), GOOGLE_CLOUD);
  assert.doesNotMatch(googleOnly.join("\n"), API_KEYS);
  const none = buildChecklist(REF, { state: { google: true, anonKeyInEnv: true, redirectAllowed: true } });
  assert.equal(none.length, 1);
  assert.doesNotMatch(none[0], /https:/);
});

/* ---------------- token discovery ---------------- */

test("readCliToken: SUPABASE_ACCESS_TOKEN wins, then the keychain on macOS, then the CLI's file, else null", () => {
  const home = mkdtempSync(join(tmpdir(), "extstart-home-"));
  const noKeychain = () => {
    throw new Error("The specified item could not be found in the keychain.");
  };
  assert.deepEqual(
    readCliToken({ env: { SUPABASE_ACCESS_TOKEN: TOKEN }, exec: noKeychain, platform: "darwin", home }),
    { token: TOKEN, source: "env" },
  );
  assert.deepEqual(readCliToken({ env: {}, exec: () => `${TOKEN}\n`, platform: "darwin", home }), {
    token: TOKEN,
    source: "keychain",
  });
  assert.deepEqual(readCliToken({ env: {}, exec: noKeychain, platform: "darwin", home }), {
    token: null,
    source: null,
  });
  mkdirSync(join(home, ".supabase"));
  writeFileSync(join(home, ".supabase/access-token"), `${TOKEN}\n`);
  assert.deepEqual(readCliToken({ env: {}, exec: noKeychain, platform: "linux", home }), {
    token: TOKEN,
    source: "file",
  });
  assert.deepEqual(
    readCliToken({ env: { SUPABASE_ACCESS_TOKEN: "garbage" }, exec: noKeychain, platform: "linux", home }),
    { token: TOKEN, source: "file" },
    "a malformed env value is ignored",
  );
  assert.deepEqual(supabasePreflight({ env: {}, exec: noKeychain, platform: "linux", home }), {
    found: true,
    source: "file",
  });
});

/* ---------------- orchestration pieces (fake API) ---------------- */

const ok = (data) => ({ ok: true, status: 200, data });
const fail = (status, message) => ({ ok: false, status, data: { message } });

/** A scripted Management API: `script[name]` is a value or a function of the call args; every call is recorded. */
function fakeApi(script = {}) {
  const calls = [];
  const method =
    (name) =>
    async (...args) => {
      calls.push({ name, args });
      const entry = script[name];
      if (entry === undefined) throw new Error(`unexpected API call: ${name}`);
      return typeof entry === "function" ? entry(...args) : entry;
    };
  const names = [
    "listOrganizations",
    "listProjects",
    "createProject",
    "getProject",
    "apiKeys",
    "listMigrations",
    "applyMigration",
    "getAuthConfig",
    "patchAuthConfig",
    "setSecrets",
    "deployFunction",
  ];
  return { calls, ...Object.fromEntries(names.map((name) => [name, method(name)])) };
}
const quiet = () => {};
const noSleep = async () => {};

test("waitForProject: ready after a COMING_UP poll; paused, failed, and timeout are reported", async () => {
  let n = 0;
  const api = fakeApi({ getProject: () => ok({ status: n++ === 0 ? "COMING_UP" : "ACTIVE_HEALTHY" }) });
  assert.equal(await waitForProject(TOKEN, REF, { api, sleep: noSleep }), "ready");
  for (const [status, state] of [
    ["INACTIVE", "paused"],
    ["INIT_FAILED", "failed"],
    ["COMING_UP", "timeout"],
  ]) {
    const polled = fakeApi({ getProject: ok({ status }) });
    assert.equal(await waitForProject(TOKEN, REF, { api: polled, sleep: noSleep, attempts: 2 }), state);
  }
});

test("applySchema: applies only the pending migrations, in order, through the migration history", async () => {
  const { root } = makeRepo();
  const api = fakeApi({
    listMigrations: ok([{ version: "20260824000000", name: "extensionstart_core" }]),
    applyMigration: ok({}),
  });
  assert.deepEqual(await applySchema(TOKEN, REF, root, { api, log: quiet }), { ok: true, applied: 1, skipped: 1 });
  const applied = api.calls.filter((c) => c.name === "applyMigration");
  assert.equal(applied.length, 1);
  assert.equal(applied[0].args[2].version, "20260901000000");
  assert.match(applied[0].args[2].query, /create table public\.other/);
});

test("applySchema: nothing pending applies nothing; a failure stops with the CLI command", async () => {
  const { root } = makeRepo();
  const lines = [];
  const done = fakeApi({ listMigrations: ok([{ version: "20260824000000" }, { version: "20260901000000" }]) });
  assert.deepEqual(await applySchema(TOKEN, REF, root, { api: done, log: quiet }), {
    ok: true,
    applied: 0,
    skipped: 2,
  });
  const broken = fakeApi({
    listMigrations: fail(500, "history unavailable"),
    applyMigration: fail(400, "syntax error at or near"),
  });
  const result = await applySchema(TOKEN, REF, root, { api: broken, log: (l) => lines.push(l) });
  assert.deepEqual(result, { ok: false, applied: 0, skipped: 0 });
  assert.match(lines.join("\n"), /syntax error at or near/);
  assert.match(lines.join("\n"), /supabase db push/);
});

test("deployApi: uploads the function's files with the kit's verify_jwt; a failure prints the CLI command", async () => {
  const { root } = makeRepo();
  const api = fakeApi({ deployFunction: ok({ id: "f1", slug: "api", version: 1 }) });
  const lines = [];
  assert.equal(await deployApi(TOKEN, REF, root, { api, log: (l) => lines.push(l) }), true);
  const [, ref, form] = api.calls[0].args;
  assert.equal(ref, REF);
  assert.equal(JSON.parse(String(form.get("metadata"))).verify_jwt, false);
  assert.deepEqual(
    form.getAll("file").map((f) => f.name),
    [`${FUNCTION_REMOTE_PREFIX}/core/types.ts`, `${FUNCTION_REMOTE_PREFIX}/index.ts`],
  );
  assert.ok(lines.join("\n").includes(`https://${REF}.supabase.co/functions/v1/api`));
  const broken = fakeApi({ deployFunction: fail(403, "forbidden") });
  assert.equal(await deployApi(TOKEN, REF, root, { api: broken, log: (l) => lines.push(l) }), false);
  assert.match(lines.join("\n"), /supabase functions deploy api/);
});

test("configureAuth: patches exactly the settings the extension needs and merges the allowlist", async () => {
  const api = fakeApi({
    getAuthConfig: ok({ uri_allow_list: "https://acme.example", external_google_enabled: false }),
    patchAuthConfig: (_t, _r, body) => ok({ ...body, external_google_enabled: body.external_google_enabled ?? false }),
  });
  const redirect = redirectUri("abcdefghijklmnopabcdefghijklmnop");
  const result = await configureAuth(TOKEN, REF, { api, anonymous: true, redirect, log: quiet });
  assert.deepEqual(result, { ok: true, google: false, redirectAllowed: true });
  const body = api.calls.find((c) => c.name === "patchAuthConfig").args[2];
  assert.deepEqual(body, {
    external_email_enabled: true,
    mailer_autoconfirm: true,
    security_manual_linking_enabled: true,
    external_anonymous_users_enabled: true,
    mailer_subjects_recovery: RESET_EMAIL.subject,
    mailer_templates_recovery_content: RESET_EMAIL.content,
    uri_allow_list: `https://acme.example,${redirect}`,
  });
  assert.match(body.mailer_templates_recovery_content, /\{\{ \.Token \}\}/, "the reset email carries the code");
  // Not anonymous-first: the anonymous flag is left alone. With a Google client: switched on.
  const api2 = fakeApi({ getAuthConfig: ok({}), patchAuthConfig: (_t, _r, b) => ok(b) });
  const google = await configureAuth(TOKEN, REF, {
    api: api2,
    anonymous: false,
    redirect: null,
    google: { clientId: "1-x.apps.googleusercontent.com", secret: "GOCSPX-s" },
    log: quiet,
  });
  const body2 = api2.calls.find((c) => c.name === "patchAuthConfig").args[2];
  assert.equal("external_anonymous_users_enabled" in body2, false);
  assert.equal(body2.external_google_enabled, true);
  assert.equal(body2.external_google_secret, "GOCSPX-s");
  assert.deepEqual(google, { ok: true, google: true, redirectAllowed: true });
});

test("configureAuth: a reset template that already carries the code stays the buyer's", async () => {
  const own = "<p>Hi! Your code: {{ .Token }}</p>";
  const api = fakeApi({
    getAuthConfig: ok({ mailer_templates_recovery_content: own }),
    patchAuthConfig: (_t, _r, b) => ok(b),
  });
  await configureAuth(TOKEN, REF, { api, anonymous: false, redirect: null, log: quiet });
  const body = api.calls.find((c) => c.name === "patchAuthConfig").args[2];
  assert.equal("mailer_templates_recovery_content" in body, false);
  assert.equal("mailer_subjects_recovery" in body, false);
});

test("configureAuth: a read or write failure is reported, never thrown", async () => {
  const lines = [];
  const read = { api: fakeApi({ getAuthConfig: fail(500, "nope") }), anonymous: true, redirect: null, log: quiet };
  assert.deepEqual(await configureAuth(TOKEN, REF, read), { ok: false, google: null, redirectAllowed: null });
  const api = fakeApi({
    getAuthConfig: ok({ external_google_enabled: true }),
    patchAuthConfig: fail(400, "bad field"),
  });
  const redirect = "https://x.chromiumapp.org/";
  assert.deepEqual(await configureAuth(TOKEN, REF, { api, anonymous: true, redirect, log: (l) => lines.push(l) }), {
    ok: false,
    google: true,
    redirectAllowed: null,
  });
  assert.match(lines.join("\n"), /HTTP 400: bad field/);
});

/* ---------------- the whole step ---------------- */

/** Scripted prompter: answers are consumed in call order, whatever the prompt kind. */
function fakePrompter(answers) {
  const queue = [...answers];
  const next = (kind, q) => {
    const a = queue.shift();
    if (a === undefined) throw new Error(`unexpected ${kind} prompt: ${q}`);
    return a;
  };
  return {
    ask: async (q) => next("ask", q),
    confirm: async (q) => next("confirm", q),
    select: async (q) => next("select", q),
    secret: async (q) => next("secret", q),
    close() {},
  };
}

const HAPPY = (extra = {}) => ({
  listOrganizations: ok([{ id: "o1", slug: "acme", name: "Acme" }]),
  getProject: ok({ status: "ACTIVE_HEALTHY" }),
  apiKeys: ok([
    { name: "anon", type: "legacy", api_key: "eyJ-anon" },
    { name: "default", type: "publishable", api_key: "sb_publishable_1" },
  ]),
  listMigrations: ok([]),
  applyMigration: ok({}),
  deployFunction: ok({ id: "f1", slug: "api", version: 1 }),
  getAuthConfig: ok({ uri_allow_list: "", external_google_enabled: false }),
  patchAuthConfig: (_t, _r, body) => ok({ external_google_enabled: false, ...body }),
  ...extra,
});
const noKeychain = () => {
  throw new Error("no keychain");
};

/** runSupabaseSetup with a fake API, no keychain and no waits; the lines it printed. */
async function setup(
  root,
  { api, prompter = null, args = { supabaseProject: REF }, env = { SUPABASE_ACCESS_TOKEN: TOKEN } },
) {
  const lines = [];
  const result = await runSupabaseSetup(root, {
    prompter,
    args,
    log: (l = "") => lines.push(l),
    api,
    env,
    exec: noKeychain,
    sleep: noSleep,
  });
  return { result, lines, out: lines.join("\n") };
}

test("runSupabaseSetup: headless with an env token and an existing ref wires everything in", async () => {
  const { root, extensionId } = makeRepo();
  const api = fakeApi(HAPPY());
  const { result, lines, out } = await setup(root, { api });
  assert.deepEqual(result, { ok: true, ref: REF, token: TOKEN });
  const env = readFileSync(join(root, "apps/extension/.env"), "utf8");
  assert.match(env, /^WXT_BACKEND=supabase$/m);
  assert.match(env, new RegExp(`^WXT_SUPABASE_URL=https://${REF}\\.supabase\\.co$`, "m"));
  assert.match(env, /^WXT_SUPABASE_ANON_KEY=sb_publishable_1$/m);
  assert.match(env, new RegExp(`^WXT_API_URL=https://${REF}\\.supabase\\.co/functions/v1/api$`, "m"));
  assert.match(env, /^WXT_ANONYMOUS_AUTH=true$/m, "other lines survive");
  assert.deepEqual(
    api.calls.map((c) => c.name),
    [
      "listOrganizations",
      "getProject",
      "apiKeys",
      "listMigrations",
      "applyMigration",
      "applyMigration",
      "deployFunction",
      "getAuthConfig",
      "patchAuthConfig",
    ],
  );
  const patch = api.calls.find((c) => c.name === "patchAuthConfig").args[2];
  assert.equal(patch.external_anonymous_users_enabled, true);
  assert.equal(patch.uri_allow_list, redirectUri(extensionId));
  assert.ok(
    api.calls.every((c) => c.args[0] === TOKEN),
    "every call carries the token",
  );
  assert.match(out, /SUPABASE_ACCESS_TOKEN/);
  assert.equal(stepsOf(lines).length, 1, "only the Google client is left");
  assert.match(out, GOOGLE_CLOUD);
  assert.ok(!out.includes(TOKEN), "the token is never printed");
});

test("runSupabaseSetup: interactive create picks org, region and name, waits for the project, then offers the Google paste", async () => {
  const { root } = makeRepo({ anonymous: false });
  let polls = 0;
  const api = fakeApi(
    HAPPY({
      createProject: (_t, body) => ok({ ref: REF, status: "COMING_UP", name: body.name }),
      getProject: () => ok({ status: polls++ < 2 ? "COMING_UP" : "ACTIVE_HEALTHY" }),
    }),
  );
  const prompter = fakePrompter(["create", "eu-west-1", "Acme Ext", "1-x.apps.googleusercontent.com", "GOCSPX-secret"]);
  const { result, lines, out } = await setup(root, { api, prompter, args: {} });
  assert.deepEqual(result, { ok: true, ref: REF, token: TOKEN });
  const create = api.calls.find((c) => c.name === "createProject").args[1];
  assert.equal(create.organizationSlug, "acme");
  assert.equal(create.region, "eu-west-1");
  assert.equal(create.name, "Acme Ext");
  assert.match(create.dbPass, /^[A-Za-z0-9]{32}$/);
  assert.equal(api.calls.filter((c) => c.name === "getProject").length, 3, "polled until healthy");
  const patches = api.calls.filter((c) => c.name === "patchAuthConfig");
  assert.equal(patches.length, 2, "settings first, then Google with the pasted client");
  assert.equal("external_anonymous_users_enabled" in patches[0].args[2], false, "not anonymous-first");
  assert.equal(patches[1].args[2].external_google_client_id, "1-x.apps.googleusercontent.com");
  assert.equal(patches[1].args[2].external_google_secret, "GOCSPX-secret");
  assert.ok(out.includes(DASHBOARD), "the new project's dashboard");
  assert.ok(!out.includes(create.dbPass), "the database password is never printed");
  assert.ok(!out.includes("GOCSPX-secret"), "the client secret is never printed");
  const last = lines.slice(lines.lastIndexOf(""));
  assert.equal(stepsOf(last).length, 0, "after the paste, nothing is left");
  assert.doesNotMatch(last.join("\n"), /https:/);
});

test("runSupabaseSetup: a pasted token, an existing project from the list, and a skipped Google paste", async () => {
  const { root } = makeRepo();
  const api = fakeApi(
    HAPPY({ listProjects: ok([{ ref: REF, name: "Acme Ext", region: "us-east-1", status: "ACTIVE_HEALTHY" }]) }),
  );
  const prompter = fakePrompter([TOKEN, "existing", REF, ""]);
  const { result } = await setup(root, { api, prompter, args: {}, env: {} });
  assert.deepEqual(result, { ok: true, ref: REF, token: TOKEN });
  assert.equal(api.calls.filter((c) => c.name === "patchAuthConfig").length, 1);
  assert.ok(api.calls.some((c) => c.name === "listProjects"));
});

test("runSupabaseSetup: stops cleanly without a token, with a rejected token, with several orgs headless, and with a paused project", async () => {
  const { root } = makeRepo();
  const twoOrgs = ok([
    { slug: "a", name: "A" },
    { slug: "b", name: "B" },
  ]);
  for (const [run, reason, said] of [
    [{ api: fakeApi({}), env: {} }, "no-token", /supabase login/],
    [{ api: fakeApi({}), env: {}, prompter: fakePrompter([""]), args: {} }, "no-token", /supabase login/],
    [{ api: fakeApi({}), env: {}, prompter: fakePrompter(["sbp_nope"]), args: {} }, "bad-token", /--supabase/],
    [{ api: fakeApi({ listOrganizations: fail(401, "Unauthorized") }) }, "bad-token", /HTTP 401: Unauthorized/],
    [
      { api: fakeApi({ listOrganizations: twoOrgs }), args: { supabaseCreate: true } },
      "ambiguous-organization",
      /--supabase-org/,
    ],
    [{ api: fakeApi(HAPPY()), args: { supabaseProject: "nope" } }, "bad-project-ref", /--supabase-project/],
  ]) {
    const { result, out } = await setup(root, run);
    assert.deepEqual(result, { ok: false, reason });
    assert.match(out, said);
  }
  const paused = await setup(root, { api: fakeApi(HAPPY({ getProject: ok({ status: "INACTIVE" }) })) });
  assert.deepEqual(paused.result, { ok: false, reason: "project-paused", ref: REF });
  assert.ok(paused.out.includes(DASHBOARD), "where to restore it");
});

test("runSupabaseSetup: headless --supabase-create with one org uses it and the default region; a failed create says why", async () => {
  const { root } = makeRepo();
  const api = fakeApi(
    HAPPY({ createProject: (_t, body) => ok({ ref: REF, status: "COMING_UP", region: body.region }) }),
  );
  const { result, out } = await setup(root, { api, args: { supabaseCreate: true } });
  assert.equal(result.ok, true);
  const create = api.calls.find((c) => c.name === "createProject").args[1];
  assert.equal(create.organizationSlug, "acme");
  assert.equal(create.region, DEFAULT_REGION);
  assert.equal(create.name, "Acme Ext", "the site name");
  assert.ok(!out.includes(create.dbPass), "a headless create (CI) never logs the database password");
  const limit = "You have reached the maximum number of free projects";
  const limited = await setup(root, {
    api: fakeApi(HAPPY({ createProject: fail(402, limit) })),
    args: { supabaseCreate: true },
  });
  assert.deepEqual(limited.result, { ok: false, reason: "create-failed" });
  assert.ok(limited.out.includes(limit), "the API's own reason");
  assert.match(limited.out, /pnpm create extstart --supabase/);
});

test("runSupabaseSetup: without the publishable key the .env gets the URLs and the checklist says where to copy it", async () => {
  const { root } = makeRepo();
  const { result, lines, out } = await setup(root, { api: fakeApi(HAPPY({ apiKeys: fail(403, "forbidden") })) });
  assert.deepEqual(result, { ok: true, ref: REF, token: TOKEN });
  assert.equal(stepsOf(lines).length, 2);
  assert.match(out, API_KEYS);
  assert.match(out, /WXT_SUPABASE_ANON_KEY/);
  assert.match(readFileSync(join(root, "apps/extension/.env"), "utf8"), /^WXT_SUPABASE_ANON_KEY=$/m);
});

test("runSupabaseSetup: a schema or deploy failure is a failed step that names its project, after the auth settings and the checklist", async () => {
  const { root } = makeRepo();
  for (const [broken, reason] of [
    [{ applyMigration: fail(400, "syntax error") }, "schema-failed"],
    [{ deployFunction: fail(500, "bundle failed") }, "deploy-failed"],
  ]) {
    const api = fakeApi(HAPPY(broken));
    const { result, out } = await setup(root, { api });
    assert.deepEqual(result, { ok: false, ref: REF, reason });
    assert.ok(
      api.calls.some((c) => c.name === "patchAuthConfig"),
      "the auth settings still go through",
    );
    assert.match(out, /pnpm create extstart --supabase/);
  }
});
