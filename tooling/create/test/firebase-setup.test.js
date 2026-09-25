import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  applyFirebaseConfig,
  applyFirebaserc,
  buildChecklist,
  checkSignInReadiness,
  classifyFirestoreCreateError,
  cliErrorMessage,
  configState,
  createFirebaseCli,
  createGoogleApi,
  deployFirestoreRules,
  deployHostingSite,
  deriveEnvValues,
  ensureFirestoreDatabase,
  EXAMPLE_BROADCAST,
  firebasePreflight,
  parseAccount,
  parseCliJson,
  parseSdkConfig,
  pointLinksAtSite,
  runFirebaseSetup,
  seedExampleBroadcast,
  validateProjectId,
} from "../lib/firebase-setup.js";

/* ---------------- pure ---------------- */

test("validateProjectId: Google Cloud's rules, each refusal with its reason", () => {
  for (const [id, problem] of [
    ["my-extension-app", null],
    ["abc123", null],
    ["a" + "b".repeat(29), null],
    ["short", /6-30/],
    ["x".repeat(31), /6-30/],
    ["MyProject", /lowercase/],
    ["1project", /letter/],
    ["my_project", /lowercase/],
    ["myproject-", /hyphen/],
  ]) {
    const result = validateProjectId(id);
    if (problem === null) assert.equal(result, null, id);
    else assert.match(result ?? "", problem, id);
  }
});

test("parseCliJson: the payload, after any spinner lines; the CLI's own error; garbage with context", () => {
  assert.equal(parseCliJson('{"status":"success","result":[{"projectId":"p1"}]}').result[0].projectId, "p1");
  const spinner =
    '- Preparing the list of your Firebase projects\n✔ done\n{\n  "status": "success",\n  "result": []\n}';
  assert.deepEqual(parseCliJson(spinner).result, []);
  for (const [stdout, error] of [
    ['{"status":"error","error":"Failed to list Firebase projects."}', /Failed to list Firebase projects/],
    ["command not found", /command not found/],
    ["{not json", /\{not json/],
  ]) {
    assert.throws(() => parseCliJson(stdout), error);
  }
});

test("cliErrorMessage: prefers the CLI's --json error, then stderr, then message", () => {
  const jsonErr = Object.assign(new Error("exit 1"), {
    stdout: '- spinner\n{"status":"error","error":"Project id is taken."}',
  });
  assert.match(cliErrorMessage(jsonErr), /Project id is taken/);
  const stderrErr = Object.assign(new Error("exit 1"), { stdout: "", stderr: "Error: boom\n" });
  assert.match(cliErrorMessage(stderrErr), /boom/);
  assert.match(cliErrorMessage(new Error("spawn firebase ENOENT")), /ENOENT/);
});

const API_DISABLED_MSG =
  "Request to https://firestore.googleapis.com/v1/projects/x/databases had HTTP Error: 403, " +
  "Cloud Firestore API has not been used in project x before or it is disabled. " +
  "Enable it by visiting https://console.developers.google.com/... then retry.";

const WEB_CONFIG = {
  apiKey: "AIzaSyTEST",
  authDomain: "my-proj.firebaseapp.com",
  projectId: "my-proj",
  storageBucket: "my-proj.firebasestorage.app",
  messagingSenderId: "1234567890",
  appId: "1:1234567890:web:abc123",
};

test("parseSdkConfig: every shape apps:sdkconfig has shipped; without the essentials it throws", () => {
  const { apiKey, projectId, appId } = WEB_CONFIG;
  const jsBody = `firebase.initializeApp({\n  apiKey: '${apiKey}',\n  projectId: '${projectId}',\n  appId: '${appId}',\n});`;
  for (const [parsed, expected] of [
    [{ status: "success", result: { fileName: "x.js", sdkConfig: WEB_CONFIG } }, WEB_CONFIG],
    [{ result: { fileContents: `firebase.initializeApp(${JSON.stringify(WEB_CONFIG, null, 2)});` } }, WEB_CONFIG],
    [{ result: { fileContents: jsBody } }, { apiKey, projectId, appId }],
    [{ result: WEB_CONFIG }, WEB_CONFIG],
  ]) {
    assert.deepEqual(parseSdkConfig(parsed), expected);
  }
  for (const parsed of [{ result: { sdkConfig: { projectId: "p" } } }, { result: {} }]) {
    assert.throws(() => parseSdkConfig(parsed), /apps:sdkconfig/);
  }
});

// Representative slice of apps/extension/utils/firebase.ts: the placeholder
// block, and the WXT_FIREBASE_* override block that must never be touched.
const FIREBASE_TS = `import { initializeApp } from 'firebase/app';

// TODO: Replace with YOUR Firebase project config before sign-in will work.
const firebaseConfig = {
  apiKey: "PASTE_YOUR_FIREBASE_API_KEY",
  authDomain: "PASTE_YOUR_PROJECT.firebaseapp.com",
  projectId: "PASTE_YOUR_PROJECT_ID",
  storageBucket: "PASTE_YOUR_PROJECT.firebasestorage.app",
  messagingSenderId: "PASTE_YOUR_SENDER_ID",
  appId: "PASTE_YOUR_APP_ID",
};

const env = import.meta.env;
const config = {
  apiKey: (env.WXT_FIREBASE_API_KEY as string | undefined) ?? firebaseConfig.apiKey,
  authDomain: (env.WXT_FIREBASE_AUTH_DOMAIN as string | undefined) ?? firebaseConfig.authDomain,
  projectId: (env.WXT_FIREBASE_PROJECT_ID as string | undefined) ?? firebaseConfig.projectId,
};

export const firebaseConfigured = !config.apiKey.startsWith("PASTE_");
`;

test("applyFirebaseConfig: fills the placeholder block", () => {
  const { output, changed } = applyFirebaseConfig(FIREBASE_TS, WEB_CONFIG);
  assert.equal(changed, true);
  for (const [key, value] of Object.entries(WEB_CONFIG)) assert.ok(output.includes(`${key}: "${value}",`), key);
  assert.ok(!output.includes("PASTE_YOUR"));
});

test("applyFirebaseConfig: leaves the WXT_FIREBASE_* override block untouched", () => {
  const { output } = applyFirebaseConfig(FIREBASE_TS, WEB_CONFIG);
  const tail = (s) => s.slice(s.indexOf("const env = import.meta.env;"));
  assert.equal(tail(output), tail(FIREBASE_TS));
});

test("applyFirebaseConfig: a re-run overwrites a real config; the same config changes nothing; missing keys stay", () => {
  const once = applyFirebaseConfig(FIREBASE_TS, WEB_CONFIG).output;
  const rerun = applyFirebaseConfig(once, { ...WEB_CONFIG, projectId: "other-proj", apiKey: "AIzaSyOTHER" });
  assert.equal(rerun.changed, true);
  assert.match(rerun.output, /projectId: "other-proj",/);
  assert.match(rerun.output, /apiKey: "AIzaSyOTHER",/);
  assert.equal(applyFirebaseConfig(once, WEB_CONFIG).changed, false);
  const partial = applyFirebaseConfig(FIREBASE_TS, { apiKey: "AIzaSyTEST" }).output;
  assert.match(partial, /apiKey: "AIzaSyTEST",/);
  assert.match(partial, /appId: "PASTE_YOUR_APP_ID",/);
});

test("applyFirebaseConfig: no config block throws (file layout changed)", () => {
  assert.throws(() => applyFirebaseConfig("export const x = 1;", WEB_CONFIG), /firebaseConfig/);
});

test("configState: placeholder vs configured (override block does not confuse it)", () => {
  assert.equal(configState(FIREBASE_TS), "placeholder");
  // firebaseConfigured's own "PASTE_" literal lives OUTSIDE the config block.
  assert.equal(configState(applyFirebaseConfig(FIREBASE_TS, WEB_CONFIG).output), "configured");
});

test("applyFirebaseConfig: works on the signInWithPopup.js shape too", () => {
  const popup = `import { initializeApp } from 'https://www.gstatic.com/firebasejs/12.3.0/firebase-app.js';
const firebaseConfig = {
  apiKey: "PASTE_YOUR_FIREBASE_API_KEY",
  projectId: "PASTE_YOUR_PROJECT_ID",
  appId: "PASTE_YOUR_APP_ID",
};
initializeApp(firebaseConfig);
`;
  const { output } = applyFirebaseConfig(popup, WEB_CONFIG);
  assert.ok(!output.includes("PASTE_"));
  assert.match(output, /projectId: "my-proj",/);
  assert.match(output, /initializeApp\(firebaseConfig\);/);
});

test("applyFirebaserc: the project becomes the default, other keys stay, a missing or corrupt file starts fresh", () => {
  const placeholder = '{\n  "projects": {\n    "default": "your-firebase-project-id"\n  }\n}\n';
  assert.equal(applyFirebaserc(placeholder, "my-proj"), '{\n  "projects": {\n    "default": "my-proj"\n  }\n}\n');
  const aliases = JSON.stringify({ projects: { default: "old", staging: "stage-proj" }, targets: { x: 1 } });
  for (const [source, expected] of [
    [aliases, { projects: { default: "my-proj", staging: "stage-proj" }, targets: { x: 1 } }],
    [null, { projects: { default: "my-proj" } }],
    ["{oops", { projects: { default: "my-proj" } }],
    ["[1,2]", { projects: { default: "my-proj" } }],
  ]) {
    assert.deepEqual(JSON.parse(applyFirebaserc(source, "my-proj")), expected);
  }
});

test("deriveEnvValues: hosting + deterministic functions URL", () => {
  assert.deepEqual(deriveEnvValues("my-proj"), {
    WXT_FIREBASE_HOSTING_URL: "https://my-proj.firebaseapp.com",
    WXT_API_URL: "https://us-central1-my-proj.cloudfunctions.net/api",
  });
});

test("classifyFirestoreCreateError: the observed messages", () => {
  for (const [message, kind] of [
    [API_DISABLED_MSG, "api-disabled"],
    ["Database (default) already exists", "already-exists"],
    ["Error: ALREADY_EXISTS", "already-exists"],
    ["Permission denied on resource project x", "other"],
  ]) {
    assert.equal(classifyFirestoreCreateError(message), kind);
  }
});

test("parseAccount: firebase-tools 15 login:list shape; nobody logged in is null, missing pieces go null", () => {
  for (const [parsed, account] of [
    [
      { result: [{ user: { email: "a@b.c" }, tokens: { refresh_token: "r", access_token: "a" } }] },
      { email: "a@b.c", refreshToken: "r", accessToken: "a" },
    ],
    [{ result: [{}] }, { email: null, refreshToken: null, accessToken: null }],
    [{ result: [] }, null],
    [{}, null],
  ]) {
    assert.deepEqual(parseAccount(parsed), account);
  }
});

test("firebasePreflight: installed or not, and who is logged in; a failing login:list reads as logged out", async () => {
  const account = { status: "success", result: [{ user: { email: "a@b.c" }, tokens: { refresh_token: "r" } }] };
  const enoent = Object.assign(new Error("spawn firebase ENOENT"), { code: "ENOENT" });
  for (const [version, loginList, expected] of [
    [enoent, "", { installed: false, version: null, email: null }],
    [
      "15.1.0\n",
      JSON.stringify({ status: "success", result: [] }),
      { installed: true, version: "15.1.0", email: null },
    ],
    [
      "15.1.0\n",
      `⚠  Update available\n${JSON.stringify(account)}`,
      { installed: true, version: "15.1.0", email: "a@b.c" },
    ],
    ["15.1.0\n", new Error("credentials are no longer valid"), { installed: true, version: "15.1.0", email: null }],
  ]) {
    const exec = async (_cmd, args) => {
      const out = args[0] === "--version" ? version : loginList;
      if (out instanceof Error) throw out;
      return out;
    };
    assert.deepEqual(await firebasePreflight(createFirebaseCli(exec)), expected);
  }
});

/* ---------------- the console checklist ---------------- */

/** The numbers and titles of a checklist's steps. */
const stepsOf = (lines) => lines.map((line) => /^ {2}(\d) {2}(.*)$/.exec(line)).filter(Boolean);
const PROVIDERS = /authentication\/providers/;
const BLAZE = /usage\/details/;
const CREDENTIALS = /apis\/credentials\?project=my-proj/;

test("buildChecklist: every step open by default, deep-linked into the project, without the anonymous provider", () => {
  const text = buildChecklist("my-proj").join("\n");
  assert.equal(stepsOf(buildChecklist("my-proj")).length, 3);
  for (const link of [PROVIDERS, BLAZE, CREDENTIALS]) assert.match(text, link);
  assert.match(text, /console\.firebase\.google\.com\/project\/my-proj\//);
  assert.match(text, /chrome:\/\/extensions/, "how to learn the extension id");
  assert.match(text, /WXT_GOOGLE_OAUTH_CLIENT_ID/);
  assert.ok(!text.includes("Anonymous"));
  assert.match(buildChecklist("my-proj", { anonymous: true }).join("\n"), /Anonymous/);
});

test("buildChecklist: a known extension ID prints the exact redirect URI", () => {
  const id = "fahmbmpkleggaokmciomnjbhdmebiphb";
  const text = buildChecklist("my-proj", { extensionId: id }).join("\n");
  assert.ok(text.includes(`https://${id}.chromiumapp.org/`));
  assert.match(text, /extension-public-key\.txt/);
  assert.ok(!text.includes("<extension-id>"));
  assert.ok(!text.includes("chrome://extensions"));
});

test("buildChecklist: done steps disappear and the rest renumber from 1; nothing open is one line and no links", () => {
  const blazeOnly = buildChecklist("my-proj", {
    state: { google: true, email: true, blaze: false, clientIdInEnv: true },
  });
  assert.deepEqual(
    stepsOf(blazeOnly).map((m) => m[1]),
    ["1"],
  );
  assert.match(blazeOnly.join("\n"), BLAZE);
  assert.doesNotMatch(blazeOnly.join("\n"), PROVIDERS);
  assert.doesNotMatch(blazeOnly.join("\n"), CREDENTIALS);
  const none = buildChecklist("my-proj", { state: { google: true, blaze: true, clientIdInEnv: true } });
  assert.equal(none.length, 1);
  assert.doesNotMatch(none[0], /https:/);
});

test("buildChecklist: Email/Password already on narrows the providers step to Google", () => {
  const lines = buildChecklist("my-proj", { anonymous: true, state: { email: true, anonymous: true, google: false } });
  assert.equal(stepsOf(lines).length, 3);
  const providers = stepsOf(lines)[0][2];
  assert.match(providers, /Google/);
  assert.doesNotMatch(providers, /\+ Email\/Password|Anonymous/);
});

test("buildChecklist: a client id the wizard wrote is named, in place of asking for one", () => {
  const clientId = "123-abc.apps.googleusercontent.com";
  const lines = buildChecklist("my-proj", { state: { google: true, clientId, blaze: true, clientIdInEnv: false } });
  const text = lines.join("\n");
  assert.equal(stepsOf(lines).length, 1);
  assert.match(text, CREDENTIALS);
  assert.ok(text.includes(clientId));
  assert.equal(text.match(/WXT_GOOGLE_OAUTH_CLIENT_ID/g)?.length, 1, "named once, with its value");
});

/* ---------------- Firestore: the database, its rules, the example broadcast ---------------- */

const loggedIn = { email: "a@b.c", refreshToken: "r", accessToken: "stale" };
const noSleep = async () => {};

/** ensureFirestoreDatabase harness: scripted create outcomes (the last repeats), a stub API. */
function firestoreHarness(createOutcomes, { refreshedToken = "fresh" } = {}) {
  const calls = { creates: 0, enables: [] };
  const cli = {
    firestoreCreateDefault() {
      const outcome = createOutcomes[Math.min(calls.creates++, createOutcomes.length - 1)];
      if (outcome !== "ok") throw new Error(outcome);
    },
    account: () => loggedIn,
  };
  const api = {
    refreshAccessToken: async () => refreshedToken,
    enableService: async (projectId, service, token) => {
      calls.enables.push({ projectId, service, token });
      return true;
    },
  };
  const lines = [];
  return { calls, lines, deps: { cli, api, log: (l = "") => lines.push(l), sleep: noSleep } };
}

test("ensureFirestoreDatabase: created, already there, or enabled first; anything else prints the console link", async () => {
  for (const [outcomes, created, enabled] of [
    [["ok"], true, false],
    [["Database (default) already exists"], true, false],
    [[API_DISABLED_MSG, API_DISABLED_MSG, "ok"], true, true],
    [[API_DISABLED_MSG], false, true],
    [["Permission denied"], false, false],
  ]) {
    const { calls, lines, deps } = firestoreHarness(outcomes);
    assert.equal(await ensureFirestoreDatabase("proj-1", deps), created, outcomes.join(" → "));
    assert.equal(calls.enables.length > 0, enabled);
    if (enabled)
      assert.deepEqual(calls.enables[0], { projectId: "proj-1", service: "firestore.googleapis.com", token: "fresh" });
    if (!created) assert.match(lines.join("\n"), /console\.firebase\.google\.com\/project\/proj-1\/firestore/);
    if (!created) assert.match(lines.join("\n"), /pnpm create extstart --firebase/);
  }
});

test("ensureFirestoreDatabase: the stored access token is the fallback when refresh fails", async () => {
  const { calls, deps } = firestoreHarness([API_DISABLED_MSG, "ok"], { refreshedToken: null });
  assert.equal(await ensureFirestoreDatabase("p", deps), true);
  assert.equal(calls.enables[0].token, "stale");
});

test("deployFirestoreRules: from the functions dir; a refused deploy is retried; one that keeps failing says nothing", async () => {
  for (const [failures, deployed] of [
    [0, true],
    [2, true],
    [Infinity, false],
  ]) {
    const cwds = [];
    const cli = {
      deployRules: (projectId, cwd) => {
        cwds.push(cwd);
        if (cwds.length <= failures) throw new Error("HTTP Error: 404, Database not found\nmore detail");
      },
    };
    const lines = [];
    const log = (l = "") => lines.push(l);
    assert.equal(
      await deployFirestoreRules("p", { cli, cwd: "/repo/backend/functions", log, sleep: noSleep }),
      deployed,
    );
    assert.ok(cwds.every((cwd) => cwd === "/repo/backend/functions"));
    // The API deploy ships the same rules, and Next names them when it does not happen.
    assert.deepEqual(
      lines.map((l) => /rules/.test(l)),
      deployed ? [true] : [],
    );
    assert.doesNotMatch(lines.join("\n"), /Database not found/, "a refusal is never printed");
  }
});

/** `results` are what createDocument answers, one per call; the last one repeats. */
function broadcastHarness({ results = [{ status: "created", reason: "" }], token = "fresh" } = {}) {
  const calls = [];
  const cli = { account: () => loggedIn };
  const api = {
    refreshAccessToken: async () => token,
    createDocument: async (projectId, collection, docId, fields, accessToken) => {
      calls.push({ projectId, collection, docId, fields, accessToken });
      return results[Math.min(calls.length, results.length) - 1];
    },
  };
  const lines = [];
  return { calls, lines, deps: { cli, api, log: (l = "") => lines.push(l), sleep: noSleep } };
}

const REFUSED = { status: "failed", reason: "HTTP 404: The database (default) does not exist for project p" };

test("seedExampleBroadcast: writes broadcasts/welcome through the REST API with the CLI's token", async () => {
  const { calls, lines, deps } = broadcastHarness();
  assert.equal(await seedExampleBroadcast("proj-1", deps), "created");
  const [call] = calls;
  assert.equal(call.projectId, "proj-1");
  assert.equal(call.collection, "broadcasts");
  assert.equal(call.docId, EXAMPLE_BROADCAST.id);
  assert.equal(call.accessToken, "fresh");
  assert.deepEqual(call.fields, {
    message: { stringValue: EXAMPLE_BROADCAST.message },
    level: { stringValue: "info" },
    link: { stringValue: EXAMPLE_BROADCAST.link },
  });
  assert.ok(EXAMPLE_BROADCAST.link.startsWith("https://"), "the banner renders https links only");
  assert.ok(lines.join("\n").includes("broadcasts/welcome"));
});

test("seedExampleBroadcast: already there is done; a refused write is retried quietly until it lands", async () => {
  const exists = broadcastHarness({ results: [{ status: "exists", reason: "" }] });
  assert.equal(await seedExampleBroadcast("p", exists.deps), "exists");
  assert.equal(exists.calls.length, 1, "already there is not retried");
  const late = broadcastHarness({ results: [REFUSED, REFUSED, { status: "created", reason: "" }] });
  assert.equal(await seedExampleBroadcast("p", late.deps), "created");
  assert.ok(!late.lines.join("\n").includes(REFUSED.reason), "the refusals are not printed");
});

test("seedExampleBroadcast: a failed write or no login never throws; it prints the reason and where to add one by hand", async () => {
  const failed = broadcastHarness({ results: [REFUSED] });
  assert.equal(await seedExampleBroadcast("p", failed.deps), "skipped");
  const out = failed.lines.join("\n");
  assert.ok(out.includes(REFUSED.reason));
  assert.ok(out.includes(EXAMPLE_BROADCAST.link), "the values to add by hand");
  const noLogin = broadcastHarness();
  noLogin.deps.cli = {
    account: () => {
      throw new Error("no login");
    },
  };
  assert.equal(await seedExampleBroadcast("p", noLogin.deps), "skipped");
  assert.equal(noLogin.calls.length, 0);
  assert.match(noLogin.lines.join("\n"), /login/i);
});

test("createDocument: a refused write carries the API's own message; 409 means already there", async () => {
  const answer = (status, body) => async () => ({ ok: status < 300, status, text: async () => JSON.stringify(body) });
  const fields = { message: { stringValue: "hi" } };
  const refused = createGoogleApi(
    answer(404, { error: { code: 404, message: "The database (default) does not exist for project p\nsecond line" } }),
  );
  assert.deepEqual(await refused.createDocument("p", "broadcasts", "welcome", fields, "t"), {
    status: "failed",
    reason: "HTTP 404: The database (default) does not exist for project p",
  });
  const taken = createGoogleApi(answer(409, { error: { code: 409, message: "Document already exists" } }));
  assert.deepEqual(await taken.createDocument("p", "broadcasts", "welcome", fields, "t"), {
    status: "exists",
    reason: "",
  });
  const down = createGoogleApi(async () => {
    throw new Error("getaddrinfo ENOTFOUND firestore.googleapis.com");
  });
  assert.deepEqual(await down.createDocument("p", "broadcasts", "welcome", fields, "t"), {
    status: "failed",
    reason: "network error: getaddrinfo ENOTFOUND firestore.googleapis.com",
  });
});

/* ---------------- sign-in readiness ---------------- */

function readinessHarness({
  email = false,
  anonymous = false,
  google = { enabled: true, clientId: "id.apps.googleusercontent.com" },
  blaze = true,
  enableOk = true,
} = {}) {
  const calls = { enable: [] };
  let config = { email, anonymous };
  const cli = { account: () => loggedIn };
  const api = {
    refreshAccessToken: async () => "fresh",
    authConfig: async () => config,
    enableEmailAuth: async (projectId, token, opts) => {
      calls.enable.push({ projectId, token, ...opts });
      if (enableOk) config = { email: true, anonymous: opts.anonymous || config.anonymous };
      return enableOk;
    },
    googleIdp: async () => google,
    billingEnabled: async () => blaze,
  };
  return { calls, deps: { cli, api, log: () => {} } };
}

test("checkSignInReadiness: Email/Password off → switched on through the API, then everything reported", async () => {
  const { calls, deps } = readinessHarness();
  const state = await checkSignInReadiness("proj-1", deps);
  assert.deepEqual(calls.enable, [{ projectId: "proj-1", token: "fresh", anonymous: false }]);
  assert.deepEqual(state, {
    email: true,
    anonymous: false,
    google: true,
    clientId: "id.apps.googleusercontent.com",
    blaze: true,
  });
});

test("checkSignInReadiness: anonymous-first asks for the Anonymous provider too; nothing to do when all on", async () => {
  const on = readinessHarness({ email: true, anonymous: true });
  assert.equal((await checkSignInReadiness("p", { ...on.deps, anonymous: true })).anonymous, true);
  assert.deepEqual(on.calls.enable, []);
  const partial = readinessHarness({ email: true, anonymous: false });
  await checkSignInReadiness("p", { ...partial.deps, anonymous: true });
  assert.equal(partial.calls.enable[0].anonymous, true);
});

test("checkSignInReadiness: the Google client id is reported only when the provider is on; enable failure is not fatal", async () => {
  const off = readinessHarness({
    google: { enabled: false, clientId: "stale.apps.googleusercontent.com" },
    enableOk: false,
    blaze: false,
  });
  const state = await checkSignInReadiness("p", off.deps);
  assert.deepEqual(state, { email: false, anonymous: false, google: false, clientId: null, blaze: false });
});

test("checkSignInReadiness: not logged in → every field null and no API calls", async () => {
  const { calls, deps } = readinessHarness();
  deps.cli = { account: () => null };
  const state = await checkSignInReadiness("p", deps);
  assert.deepEqual(state, { email: null, anonymous: null, google: null, clientId: null, blaze: null });
  assert.deepEqual(calls.enable, []);
});

/* ---------------- the website ---------------- */

const KIT_SITE_CONFIG = [
  "export const siteConfig = {",
  '  name: "Acme Ext",',
  '  supportEmail: "support@extensionstart.com",',
  "  urls: {",
  '    docs: "https://extensionstart.com/docs",',
  '    privacy: "https://extensionstart.com/privacy",',
  '    welcome: "",',
  "  },",
  "};",
  "",
].join("\n");
const SITE_TS = 'export const siteConfig = {\n  name: "My Extension",\n  url: "https://example.com",\n};\n';

test("pointLinksAtSite: the kit's Help, privacy and welcome links and the site's placeholder URL move to the Hosting site; an address the buyer set stays", () => {
  const root = mkdtempSync(join(tmpdir(), "extstart-links-"));
  try {
    mkdirSync(join(root, "apps/extension"), { recursive: true });
    mkdirSync(join(root, "apps/site/src"), { recursive: true });
    writeFileSync(join(root, "apps/extension/site.config.ts"), KIT_SITE_CONFIG);
    writeFileSync(join(root, "apps/site/src/site.ts"), SITE_TS);
    assert.deepEqual(pointLinksAtSite(root, "https://my-proj.web.app"), [
      "urls.docs",
      "urls.privacy",
      "urls.welcome",
      "the site's URL",
    ]);
    const config = readFileSync(join(root, "apps/extension/site.config.ts"), "utf8");
    assert.match(config, /docs: "https:\/\/my-proj\.web\.app\/help\/"/);
    assert.match(config, /privacy: "https:\/\/my-proj\.web\.app\/privacy\/"/);
    assert.match(config, /welcome: "https:\/\/my-proj\.web\.app\/welcome\/"/);
    assert.match(config, /supportEmail: "support@extensionstart\.com"/, "the support address is the buyer's to give");
    assert.match(readFileSync(join(root, "apps/site/src/site.ts"), "utf8"), /url: "https:\/\/my-proj\.web\.app"/);

    // An address the buyer set (or a rerun) is left alone.
    writeFileSync(
      join(root, "apps/extension/site.config.ts"),
      KIT_SITE_CONFIG.replace("https://extensionstart.com/docs", "https://acme.test/help/")
        .replace("https://extensionstart.com/privacy", "https://acme.test/privacy/")
        .replace('welcome: ""', 'welcome: "https://acme.test/welcome/"'),
    );
    writeFileSync(join(root, "apps/site/src/site.ts"), SITE_TS.replace("https://example.com", "https://acme.test"));
    assert.deepEqual(pointLinksAtSite(root, "https://my-proj.web.app"), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("pointLinksAtSite: without the site template there is no /help/, /privacy/ or /welcome/ to point at", () => {
  const root = mkdtempSync(join(tmpdir(), "extstart-links-"));
  try {
    mkdirSync(join(root, "apps/extension"), { recursive: true });
    writeFileSync(join(root, "apps/extension/site.config.ts"), KIT_SITE_CONFIG);
    assert.deepEqual(pointLinksAtSite(root, "https://my-proj.web.app"), []);
    assert.equal(readFileSync(join(root, "apps/extension/site.config.ts"), "utf8"), KIT_SITE_CONFIG);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("deployHostingSite: deploys from backend/firebase-hosting; a failure prints the command for later and never throws", async () => {
  const root = mkdtempSync(join(tmpdir(), "extstart-hosting-"));
  try {
    const cwds = [];
    const lines = [];
    const log = (l = "") => lines.push(l);
    mkdirSync(join(root, "apps/site"), { recursive: true });
    writeFileSync(join(root, "apps/site/package.json"), "{}");
    const cli = { deployHosting: (projectId, cwd) => cwds.push({ projectId, cwd }) };
    assert.equal(await deployHostingSite(root, "my-proj", { cli, log }), true);
    assert.deepEqual(cwds, [{ projectId: "my-proj", cwd: join(root, "backend/firebase-hosting") }]);
    assert.match(lines.join("\n"), /https:\/\/my-proj\.web\.app$/m);

    const failing = {
      deployHosting: () => {
        throw new Error("HTTP 403: permission denied\nmore");
      },
    };
    assert.equal(await deployHostingSite(root, "my-proj", { cli: failing, log }), false);
    assert.match(lines.join("\n"), /HTTP 403: permission denied/);
    assert.match(lines.join("\n"), /cd backend\/firebase-hosting && firebase deploy --only hosting/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

/* ---------------- the whole step (fake CLI and APIs, real temp files) ---------------- */

const POPUP = 'const firebaseConfig = {\n  apiKey: "PASTE_YOUR_FIREBASE_API_KEY",\n};\n';

function firebaseRepo(files = {}) {
  const root = mkdtempSync(join(tmpdir(), "extstart-firebase-"));
  for (const [path, content] of Object.entries({
    "apps/extension/utils/firebase.ts": FIREBASE_TS,
    "apps/extension/.env.example": "WXT_FIREBASE_HOSTING_URL= # TODO\nWXT_API_URL= # TODO\nWXT_ANONYMOUS_AUTH=false\n",
    "apps/extension/site.config.ts": 'export const siteConfig = {\n  name: "Acme Ext",\n};\n',
    "apps/extension/extension-public-key.txt": "",
    "backend/functions/package.json": "{}\n",
    "backend/firebase-hosting/public/signInWithPopup.js": POPUP,
    ...files,
  })) {
    mkdirSync(join(root, path, ".."), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  return root;
}

/** A logged-in CLI whose database create fails (or succeeds), and APIs that record writes. */
function stepHarness({ databaseCreates }) {
  const calls = [];
  const cli = {
    version: () => "15.0.0",
    account: () => loggedIn,
    appsListWeb: () => [{ appId: "1:1:web:1" }],
    sdkConfig: () => ({ ...WEB_CONFIG, projectId: "my-proj" }),
    firestoreCreateDefault: () => {
      calls.push("firestoreCreateDefault");
      if (!databaseCreates) throw new Error("HTTP 500: internal error");
    },
    deployRules: () => calls.push("deployRules"),
    deployHosting: () => calls.push("deployHosting"),
    use: () => {},
  };
  const api = {
    refreshAccessToken: async () => "tok",
    enableService: async () => true,
    authConfig: async () => ({ email: true, anonymous: false }),
    googleIdp: async () => ({ enabled: false, clientId: null }),
    billingEnabled: async () => false,
    enableEmailAuth: async () => true,
    createDocument: async () => {
      calls.push("createDocument");
      return { status: "created", reason: "" };
    },
  };
  const lines = [];
  return { calls, lines, deps: { cli, api, log: (l = "") => lines.push(l), sleep: noSleep } };
}

test("runFirebaseSetup: no Firestore database is a failed step that names the project; rules and the broadcast wait for it", async () => {
  const root = firebaseRepo();
  try {
    const { calls, lines, deps } = stepHarness({ databaseCreates: false });
    const result = await runFirebaseSetup(root, { prompter: null, args: { firebaseProject: "my-proj" }, ...deps });
    assert.deepEqual(result, { ok: false, projectId: "my-proj", reason: "no-database" });
    assert.ok(!calls.includes("deployRules") && !calls.includes("createDocument"));
    assert.match(lines.join("\n"), /console\.firebase\.google\.com\/project\/my-proj\/firestore/);
    assert.match(
      readFileSync(join(root, "apps/extension/.env"), "utf8"),
      /^WXT_FIREBASE_HOSTING_URL=https:\/\/my-proj\.firebaseapp\.com$/m,
      "the config is still written",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("runFirebaseSetup: the config everywhere it lives, the database, rules, broadcast and hosting, then the checklist", async () => {
  const root = firebaseRepo();
  try {
    const { calls, lines, deps } = stepHarness({ databaseCreates: true });
    const result = await runFirebaseSetup(root, { prompter: null, args: { firebaseProject: "my-proj" }, ...deps });
    assert.deepEqual(result, { ok: true, projectId: "my-proj", rules: true, hosting: true });
    assert.deepEqual(calls, ["firestoreCreateDefault", "deployRules", "createDocument", "deployHosting"]);
    const read = (path) => readFileSync(join(root, path), "utf8");
    assert.match(read("apps/extension/utils/firebase.ts"), /projectId: "my-proj",/);
    assert.match(read("backend/firebase-hosting/public/signInWithPopup.js"), /apiKey: "AIzaSyTEST",/);
    for (const rc of ["backend/functions/.firebaserc", "backend/firebase-hosting/.firebaserc"])
      assert.equal(JSON.parse(read(rc)).projects.default, "my-proj", rc);
    assert.match(lines.join("\n"), /usage\/details/, "the checklist names the Blaze step still open");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("runFirebaseSetup: points the kit's links at the project's Hosting site, then deploys it", async () => {
  const root = firebaseRepo({
    "apps/extension/site.config.ts": KIT_SITE_CONFIG,
    "apps/site/package.json": "{}",
    "apps/site/src/site.ts": SITE_TS,
  });
  try {
    const { lines, deps } = stepHarness({ databaseCreates: true });
    const result = await runFirebaseSetup(root, { prompter: null, args: { firebaseProject: "my-proj" }, ...deps });
    assert.equal(result.hosting, true);
    assert.match(
      readFileSync(join(root, "apps/extension/site.config.ts"), "utf8"),
      /docs: "https:\/\/my-proj\.web\.app\/help\/"/,
    );
    assert.match(lines.join("\n"), /https:\/\/my-proj\.web\.app/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("runFirebaseSetup: no CLI, no login, or no project stops before anything is written, naming the rerun", async () => {
  const root = firebaseRepo();
  try {
    for (const [cli, args, reason] of [
      [{ version: () => null }, { firebaseProject: "my-proj" }, "cli-missing"],
      [{ version: () => "15.0.0", account: () => null }, { firebaseProject: "my-proj" }, "not-logged-in"],
      [{ version: () => "15.0.0", account: () => loggedIn }, {}, "no-project"],
      [{ version: () => "15.0.0", account: () => loggedIn }, { firebaseProject: "Bad_Id" }, "bad-project-id"],
    ]) {
      const lines = [];
      const result = await runFirebaseSetup(root, { prompter: null, args, cli, log: (l = "") => lines.push(l) });
      assert.deepEqual(result, { ok: false, reason });
      assert.match(lines.join("\n"), /--firebase/);
    }
    assert.ok(!existsSync(join(root, "apps/extension/.env")), "nothing written");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
