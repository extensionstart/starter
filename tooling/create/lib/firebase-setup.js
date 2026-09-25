/**
 * The Firebase project step: everything the `firebase` CLI can do (create
 * or pick a project, create a web app, read its SDK config, write that
 * config into every file that carries it, create the Firestore database
 * and deploy its rules, deploy the website), what the Identity Toolkit and
 * Cloud Billing APIs can read or switch on (sign-in providers, the Blaze
 * plan, the Google client id), and a deep-linked checklist of only the
 * console steps still open.
 *
 * Every text transform here is pure and unit tested in
 * test/firebase-setup.test.js. Process execution goes through the `exec`
 * seam of createFirebaseCli and HTTP through createGoogleApi, so tests
 * never touch the real CLI or network.
 *
 * CLI output this file hedges against (observed on firebase-tools 15):
 *   - spinner lines can precede the `--json` payload: parseCliJson slices
 *     from the first "{"
 *   - `login:list` reports a user whose tokens have EXPIRED; the first real
 *     command then fails with "credentials are no longer valid … --reauth",
 *     and the step names that command instead of a stack trace
 *   - `login:list --json` includes raw refresh and access tokens: its output
 *     is parsed, never printed
 *   - `apps:sdkconfig web` has shipped three result shapes over time:
 *     parseSdkConfig accepts all of them
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import {
  apiErrorMessage,
  askOauthClientId,
  extensionId,
  request,
  retry,
  validateOauthClientId,
  wait,
  writeEnvFile,
} from "./cloud.js";
import { readEnv } from "./env-file.js";
import { KEY_FILE, redirectUri } from "./extension-key.js";
import { PLAIN, print, renderChecklist, task } from "./output.js";
import { color } from "./prompts.js";
import { run, runCaptured } from "./run.js";
import { applyStringFields, KIT_ADDRESS_RE, readSiteField, readStringField } from "./site-config.js";

const RERUN = "pnpm create extstart --firebase";

/** Repo-relative paths of every file that carries the Firebase config. */
const CONFIG_FILES = {
  firebaseTs: "apps/extension/utils/firebase.ts",
  signInPopup: "backend/firebase-hosting/public/signInWithPopup.js",
  functionsRc: "backend/functions/.firebaserc",
  hostingRc: "backend/firebase-hosting/.firebaserc",
  env: "apps/extension/.env",
};

/* ================= pure ================= */

/**
 * A Firebase (Google Cloud) project id: 6-30 characters, lowercase letters,
 * digits and hyphens, a letter first, no hyphen last. Returns an error
 * message or null.
 * @param {string} id
 */
export function validateProjectId(id) {
  if (typeof id !== "string" || id.length < 6 || id.length > 30) return "Project ids are 6-30 characters long.";
  if (!/^[a-z][a-z0-9-]*$/.test(id)) {
    return "Project ids use lowercase letters, digits, and hyphens, and start with a letter.";
  }
  if (id.endsWith("-")) return "Project ids cannot end with a hyphen.";
  return null;
}

/**
 * Parse a firebase CLI `--json` payload, tolerating spinner lines before
 * the JSON object. Throws on garbage or `"status": "error"`.
 * @param {string} stdout
 * @returns {any} the parsed object (with `result` when the CLI provides one)
 */
export function parseCliJson(stdout) {
  const start = stdout.indexOf("{");
  if (start === -1) throw new Error(`Unexpected firebase CLI output (no JSON found):\n${stdout.trim()}`);
  /** @type {any} */
  let parsed;
  try {
    parsed = JSON.parse(stdout.slice(start));
  } catch {
    throw new Error(`Could not parse firebase CLI JSON output:\n${stdout.trim().slice(0, 400)}`);
  }
  if (parsed && parsed.status === "error") throw new Error(String(parsed.error ?? "firebase CLI reported an error"));
  return parsed;
}

const SDK_CONFIG_KEYS = ["apiKey", "authDomain", "projectId", "storageBucket", "messagingSenderId", "appId"];

/**
 * The web app config out of `apps:sdkconfig web --json`, in any of the
 * shapes firebase-tools versions have used:
 *   { result: { sdkConfig: {…} } }  ·  { result: { fileContents: "…initializeApp({…})…" } }
 *   { result: {…flat config…} }     ·  {…flat config…}
 * @param {any} parsed output of parseCliJson
 * @returns {Record<string, string>} only the known config keys, values present
 */
export function parseSdkConfig(parsed) {
  const p = parsed?.result ?? parsed ?? {};
  /** @type {any} */
  let raw = null;
  if (p.sdkConfig && typeof p.sdkConfig === "object") raw = p.sdkConfig;
  else if (typeof p.fileContents === "string") {
    const m = /initializeApp\s*\(\s*(\{[\s\S]*?\})\s*\)/.exec(p.fileContents);
    if (m) {
      try {
        raw = JSON.parse(m[1]);
      } catch {
        raw = {};
        for (const key of SDK_CONFIG_KEYS) {
          const kv = new RegExp(`["']?${key}["']?\\s*:\\s*["']([^"']*)["']`).exec(m[1]);
          if (kv) raw[key] = kv[1];
        }
      }
    }
  } else if (typeof p.apiKey === "string" || typeof p.projectId === "string") raw = p;

  /** @type {Record<string, string>} */
  const config = {};
  for (const key of SDK_CONFIG_KEYS) {
    if (raw && typeof raw[key] === "string" && raw[key] !== "") config[key] = raw[key];
  }
  if (config.apiKey === undefined || config.projectId === undefined || config.appId === undefined) {
    throw new Error(
      "firebase apps:sdkconfig output did not contain a usable web config (expected at least apiKey/projectId/appId).",
    );
  }
  return config;
}

/**
 * The `const firebaseConfig = {` … `};` block, or null when the file has
 * none.
 * @param {string} source
 */
function configBlockBounds(source) {
  const start = source.indexOf("const firebaseConfig = {");
  const end = start === -1 ? -1 : source.indexOf("};", start);
  return end === -1 ? null : { start, end };
}

/**
 * "placeholder" while the PASTE_YOUR_* values are still in the
 * `const firebaseConfig = {…}` block, else "configured".
 * @param {string} source utils/firebase.ts or signInWithPopup.js content
 */
export function configState(source) {
  const block = configBlockBounds(source);
  const slice = block ? source.slice(block.start, block.end) : source;
  return slice.includes("PASTE_") ? "placeholder" : "configured";
}

/**
 * Write the web config into the `const firebaseConfig = {…}` literal of
 * utils/firebase.ts or signInWithPopup.js. Only that block changes (the
 * WXT_FIREBASE_* override block passes through), placeholders or a real
 * config alike; keys absent from `config` keep their value.
 * @param {string} source
 * @param {Record<string, string>} config
 * @returns {{ output: string, changed: boolean }}
 */
export function applyFirebaseConfig(source, config) {
  const bounds = configBlockBounds(source);
  if (!bounds) throw new Error("No `const firebaseConfig = {` block found: did the file layout change?");
  let block = source.slice(bounds.start, bounds.end);
  for (const key of SDK_CONFIG_KEYS) {
    const value = config[key];
    if (value === undefined) continue;
    block = block.replace(
      new RegExp(`(\\b${key}:\\s*")[^"]*(")`),
      (_m, pre, post) => `${pre}${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}${post}`,
    );
  }
  const output = source.slice(0, bounds.start) + block + source.slice(bounds.end);
  return { output, changed: output !== source };
}

/**
 * Point a .firebaserc at the project (projects.default). Other keys stay;
 * missing or unparsable content becomes a fresh document.
 * @param {string | null} source current file content (null = missing file)
 * @param {string} projectId
 */
export function applyFirebaserc(source, projectId) {
  /** @type {any} */
  let rc = {};
  try {
    rc = source === null ? {} : JSON.parse(source);
  } catch {
    rc = {};
  }
  if (typeof rc !== "object" || rc === null || Array.isArray(rc)) rc = {};
  rc.projects = { ...(rc.projects ?? {}), default: projectId };
  return JSON.stringify(rc, null, 2) + "\n";
}

/**
 * The .env values a project id decides: the Hosting origin of the offscreen
 * sign-in fallback and the Cloud Functions URL of the `api` function.
 * @param {string} projectId
 */
export function deriveEnvValues(projectId) {
  return {
    WXT_FIREBASE_HOSTING_URL: `https://${projectId}.firebaseapp.com`,
    WXT_API_URL: `https://us-central1-${projectId}.cloudfunctions.net/api`,
  };
}

/** The console page where the Blaze upgrade happens. @param {string} projectId */
export const blazeUrl = (projectId) => `https://console.firebase.google.com/project/${projectId}/usage/details`;

/**
 * The console steps no CLI can do, deep-linked into the right screens, and
 * only the ones `opts.state` does not report done. Unknown (null or
 * missing) counts as open: better to show a step the buyer has done than
 * to hide one they have not.
 * @param {string} projectId
 * @param {{
 *   anonymous?: boolean,
 *   extensionId?: string,
 *   state?: { email?: boolean | null, anonymous?: boolean | null, google?: boolean | null, clientId?: string | null, blaze?: boolean | null, clientIdInEnv?: boolean | null },
 * }} [opts]
 * @param {import("./output.js").Palette} [c]
 * @returns {string[]} printable lines
 */
export function buildChecklist(projectId, opts = {}, c = PLAIN) {
  const state = opts.state ?? {};
  const uri = opts.extensionId ? redirectUri(opts.extensionId) : "https://<extension-id>.chromiumapp.org/";
  /** @type {import("./output.js").ChecklistItem[]} */
  const items = [];
  if (state.google !== true) {
    const off = [
      "Google",
      ...(state.email === true ? [] : ["Email/Password"]),
      ...(opts.anonymous && state.anonymous !== true ? ["Anonymous"] : []),
    ];
    items.push({
      title: "Enable sign-in providers",
      hint: off.join(" + ") + (state.email === true ? " (Email/Password is already on)" : ""),
      link: `https://console.firebase.google.com/project/${projectId}/authentication/providers`,
      bullets: [['Click "Get started" if the page shows it, then enable each provider and save.']],
    });
  }
  if (state.blaze !== true) {
    items.push({
      title: "Upgrade to the Blaze plan",
      hint: "Cloud Functions need it",
      link: blazeUrl(projectId),
      bullets: [["The free quota covers development; nothing is billed until real traffic."]],
    });
  }
  if (state.clientIdInEnv !== true) {
    const envName = c.bold("WXT_GOOGLE_OAUTH_CLIENT_ID");
    items.push({
      title: "Point the Google OAuth client at your extension",
      hint: "the sign-in path to ship",
      link: `https://console.cloud.google.com/apis/credentials?project=${projectId}`,
      bullets: [
        [
          'Enabling Google sign-in created "Web client (auto created by Google Service)".',
          "Open it → Authorized redirect URIs → Add URI → Save:",
          `  ${c.accent(uri)}`,
        ],
        opts.extensionId
          ? [`That is your extension's ID, fixed by ${KEY_FILE}: commit that file.`]
          : [
              "<extension-id>: chrome://extensions after you load the built extension once",
              "(pnpm build → Load unpacked → copy the ID). Until then the offscreen",
              "sign-in fallback works without a client.",
            ],
        ...(typeof state.clientId === "string"
          ? [[`Its client id is already in apps/extension/.env as ${envName} (${state.clientId}).`]]
          : [
              ["No web client there? Create credentials → OAuth client ID → Web application, same URI."],
              [
                `Copy its ${c.bold("Client ID")} (ends in .apps.googleusercontent.com) and paste it below,`,
                `or set ${envName} in apps/extension/.env.`,
              ],
            ]),
      ],
    });
  }
  return renderChecklist(
    items,
    {
      one: "console step the firebase CLI cannot do.",
      many: "console steps the firebase CLI cannot do.",
      none: [
        "Nothing left in the console:",
        "sign-in providers are on, the project is on Blaze, and the OAuth client id is in apps/extension/.env.",
      ],
    },
    c,
  );
}

/**
 * Classify a `firestore:databases:create` failure so the step can heal it.
 * Observed on firebase-tools 15:
 *   - 403 "Cloud Firestore API has not been used in project … or it is
 *     disabled": project creation does not enable the API, and no CLI
 *     command does
 *   - 409 "…already exists…": an earlier run created it
 * @param {string} message
 * @returns {"api-disabled" | "already-exists" | "other"}
 */
export function classifyFirestoreCreateError(message) {
  if (/firestore\.googleapis\.com|Cloud Firestore API/i.test(message) && /disabled|has not been used/i.test(message)) {
    return "api-disabled";
  }
  if (/already exists|ALREADY_EXISTS/i.test(message)) return "already-exists";
  return "other";
}

/**
 * The logged-in account in a `login:list --json` payload (firebase-tools 15:
 * result[0].user.email and result[0].tokens), or null when nobody is. Token
 * values are for minting an access token and are never logged.
 * @param {any} parsed output of parseCliJson
 * @returns {{ email: string | null, refreshToken: string | null, accessToken: string | null } | null}
 */
export function parseAccount(parsed) {
  const first = Array.isArray(parsed?.result) ? parsed.result[0] : undefined;
  if (first === undefined) return null;
  const text = (/** @type {unknown} */ value) => (typeof value === "string" ? value : null);
  return {
    email: text(first.user?.email),
    refreshToken: text(first.tokens?.refresh_token),
    accessToken: text(first.tokens?.access_token),
  };
}

/**
 * The best message out of a failed command: the CLI's own `--json` error
 * when it printed one, else the end of stderr, else the error's message.
 * Never token material: login:list output is parsed, never echoed.
 * @param {any} error
 */
export function cliErrorMessage(error) {
  const stdout = typeof error?.stdout === "string" ? error.stdout : "";
  try {
    parseCliJson(stdout); // throws with the CLI's error message on status:error
  } catch (parsed) {
    if (parsed instanceof Error && !parsed.message.startsWith("Unexpected firebase CLI output")) return parsed.message;
  }
  const stderr = typeof error?.stderr === "string" ? error.stderr.trim() : "";
  if (stderr !== "") return stderr.split("\n").slice(-6).join("\n");
  return error instanceof Error ? error.message : String(error);
}

/* ================= the firebase CLI and the Google APIs ================= */

/** stdout of a command, its output kept off the terminal (errors carry it). */
const stdoutOf = async (cmd, args, opts) => (await runCaptured(cmd, args, opts)).stdout;

/**
 * A thin wrapper around the `firebase` CLI. Every command runs
 * non-interactively with `--json`; stderr (spinners, warnings) never
 * reaches the terminal, and a failure throws the CLI's own message.
 * @param {(cmd: string, args: string[], opts: { cwd?: string }) => Promise<string> | string} [exec] stdout
 */
export function createFirebaseCli(exec = stdoutOf) {
  /** @param {string[]} args @param {{ cwd?: string }} [opts] */
  const json = async (args, opts = {}) => {
    try {
      return await exec("firebase", [...args, "--non-interactive", "--json"], opts);
    } catch (error) {
      throw new Error(cliErrorMessage(error));
    }
  };
  return {
    /** null when the CLI is not installed, else its version */
    async version() {
      try {
        return (await exec("firebase", ["--version"], {})).trim();
      } catch {
        return null;
      }
    },
    /** The logged-in account (tokens may be expired), or null. */
    async account() {
      return parseAccount(parseCliJson(await json(["login:list"])));
    },
    /** Interactive `firebase login`: the terminal is the CLI's. Throws on failure. */
    login() {
      run("firebase", ["login"], { stdio: "inherit" });
    },
    /** @returns {Promise<Array<{ projectId: string, displayName?: string }>>} */
    async projectsList() {
      const parsed = parseCliJson(await json(["projects:list"]));
      return Array.isArray(parsed.result) ? parsed.result : [];
    },
    /** @param {string} id @param {string} displayName */
    async projectsCreate(id, displayName) {
      parseCliJson(await json(["projects:create", id, "--display-name", displayName]));
    },
    /**
     * @param {string} projectId
     * @returns {Promise<Array<{ appId: string, displayName?: string, platform?: string }>>}
     */
    async appsListWeb(projectId) {
      const parsed = parseCliJson(await json(["apps:list", "web", "--project", projectId]));
      const apps = Array.isArray(parsed.result) ? parsed.result : [];
      return apps.filter((a) => a.platform === undefined || String(a.platform).toUpperCase() === "WEB");
    },
    /** @param {string} projectId @param {string} displayName @returns {Promise<string>} appId */
    async appsCreateWeb(projectId, displayName) {
      const parsed = parseCliJson(await json(["apps:create", "web", displayName, "--project", projectId]));
      const appId = parsed?.result?.appId;
      if (typeof appId !== "string") throw new Error("firebase apps:create did not return an appId.");
      return appId;
    },
    /** @param {string} projectId @param {string} appId */
    async sdkConfig(projectId, appId) {
      return parseSdkConfig(parseCliJson(await json(["apps:sdkconfig", "web", appId, "--project", projectId])));
    },
    /** Create the `(default)` Firestore database. @param {string} projectId @param {string} location */
    async firestoreCreateDefault(projectId, location) {
      await json(["firestore:databases:create", "(default)", "--location", location, "--project", projectId]);
    },
    /** `firebase deploy --only firestore:rules` from backend/functions. @param {string} projectId @param {string} cwd */
    async deployRules(projectId, cwd) {
      await json(["deploy", "--only", "firestore:rules", "--project", projectId], { cwd });
    },
    /** Hosting from backend/firebase-hosting; its predeploy stages the website. @param {string} projectId @param {string} cwd */
    async deployHosting(projectId, cwd) {
      await json(["deploy", "--only", "hosting", "--project", projectId], { cwd });
    },
    /**
     * `firebase use <id>` in a directory. firebase-tools 13 and later keep
     * the selection in a GLOBAL config keyed by directory, and that entry
     * outranks .firebaserc: without this, a stale selection from an earlier
     * project in the same directory wins over the .firebaserc just written.
     * @param {string} projectId @param {string} cwd
     */
    async use(projectId, cwd) {
      await json(["use", projectId], { cwd });
    },
  };
}

/**
 * What the wizard reads while the buyer answers the first questions: is
 * the CLI installed, and who is logged in. Never throws and never prints.
 * Expired tokens cannot be seen here; they surface on the first real
 * command, where cliErrorMessage names `firebase login --reauth`.
 * @param {ReturnType<typeof createFirebaseCli>} [cli]
 * @returns {Promise<{ installed: boolean, version: string | null, email: string | null }>}
 */
export async function firebasePreflight(cli = createFirebaseCli()) {
  const version = await cli.version();
  if (version === null) return { installed: false, version: null, email: null };
  try {
    return { installed: true, version, email: (await cli.account())?.email ?? null };
  } catch {
    return { installed: true, version, email: null };
  }
}

// firebase-tools' own public OAuth client, an "installed application"
// client whose secret ships in every firebase-tools install by design. It
// only mints a short-lived access token from the CLI's refresh token, for
// the APIs the CLI has no command for.
const FIREBASE_TOOLS_CLIENT_ID = "563584335869-fgrhgmd47bqnekij5i8b5pr03ho849e6.apps.googleusercontent.com";
const FIREBASE_TOOLS_CLIENT_SECRET = "j9iVZfS8kkCEFUPaAeJV0sAi";

/**
 * The Google API calls the firebase CLI has no command for. Nothing here
 * logs, and the Google sign-in client SECRET the Identity Toolkit returns
 * is dropped.
 * @param {typeof fetch} [fetchImpl]
 */
export function createGoogleApi(fetchImpl = fetch) {
  const IDENTITY = "https://identitytoolkit.googleapis.com";
  /** @param {string} url @param {Parameters<typeof request>[1]} [opts] */
  const call = (url, opts = {}) => request(url, { ...opts, fetchImpl });
  /** A POST with no body: Google answers 411 without the length. */
  const EMPTY = { "Content-Length": "0" };
  return {
    /** @param {string} refreshToken @returns {Promise<string | null>} */
    async refreshAccessToken(refreshToken) {
      const { data } = await call("https://oauth2.googleapis.com/token", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          client_id: FIREBASE_TOOLS_CLIENT_ID,
          client_secret: FIREBASE_TOOLS_CLIENT_SECRET,
          grant_type: "refresh_token",
          refresh_token: refreshToken,
        }).toString(),
      });
      return typeof data?.access_token === "string" ? data.access_token : null;
    },
    /** @param {string} projectId @param {string} service @param {string} token */
    async enableService(projectId, service, token) {
      const url = `https://serviceusage.googleapis.com/v1/projects/${projectId}/services/${service}:enable`;
      return (await call(url, { method: "POST", token, headers: EMPTY })).ok;
    },
    /**
     * Firebase Auth's sign-in config, or null when it cannot be read (a
     * fresh project has none until Auth is initialized).
     * @param {string} projectId @param {string} token
     * @returns {Promise<{ email: boolean, anonymous: boolean } | null>}
     */
    async authConfig(projectId, token) {
      const { ok, data } = await call(`${IDENTITY}/admin/v2/projects/${projectId}/config`, { token });
      if (!ok) return null;
      return { email: data?.signIn?.email?.enabled === true, anonymous: data?.signIn?.anonymous?.enabled === true };
    },
    /**
     * The Google provider: on or off, and the web OAuth client id Firebase
     * created for it (the one the extension needs). null when unreadable.
     * @param {string} projectId @param {string} token
     * @returns {Promise<{ enabled: boolean, clientId: string | null } | null>}
     */
    async googleIdp(projectId, token) {
      const { ok, data } = await call(`${IDENTITY}/admin/v2/projects/${projectId}/defaultSupportedIdpConfigs`, {
        token,
      });
      if (!ok) return null;
      const configs = Array.isArray(data?.defaultSupportedIdpConfigs) ? data.defaultSupportedIdpConfigs : [];
      const google = configs.find((entry) => String(entry?.name ?? "").endsWith("/google.com"));
      const clientId = typeof google?.clientId === "string" && google.clientId !== "" ? google.clientId : null;
      return { enabled: google?.enabled === true, clientId };
    },
    /**
     * Whether the project is on the Blaze plan (a billing account attached),
     * or null when unreadable.
     * @param {string} projectId @param {string} token
     * @returns {Promise<boolean | null>}
     */
    async billingEnabled(projectId, token) {
      const { ok, data } = await call(`https://cloudbilling.googleapis.com/v1/projects/${projectId}/billingInfo`, {
        token,
      });
      return ok ? data?.billingEnabled === true : null;
    },
    /**
     * Switch on Email/Password (and Anonymous when asked) sign-in. A fresh
     * project answers the first PATCH with "not initialized"; initializing
     * Auth is the console's "Get started" click, so do that and try once more.
     * @param {string} projectId @param {string} token @param {{ anonymous?: boolean }} [opts]
     * @returns {Promise<boolean>}
     */
    async enableEmailAuth(projectId, token, { anonymous = false } = {}) {
      const mask = [
        "signIn.email.enabled",
        "signIn.email.passwordRequired",
        ...(anonymous ? ["signIn.anonymous.enabled"] : []),
      ];
      const body = {
        signIn: {
          email: { enabled: true, passwordRequired: true },
          ...(anonymous ? { anonymous: { enabled: true } } : {}),
        },
      };
      const patch = async () =>
        (
          await call(`${IDENTITY}/admin/v2/projects/${projectId}/config?updateMask=${mask.join(",")}`, {
            method: "PATCH",
            token,
            body,
          })
        ).ok;
      if (await patch()) return true;
      await call(`${IDENTITY}/v2/projects/${projectId}/identityPlatform:initializeAuth`, {
        method: "POST",
        token,
        headers: EMPTY,
      });
      return patch();
    },
    /**
     * Create one Firestore document with a fixed id in the `(default)`
     * database. "exists" when the id is taken (409), which counts as done;
     * a failure carries the API's own reason. `fields` are in Firestore's
     * typed-value form.
     * @param {string} projectId @param {string} collection @param {string} docId
     * @param {Record<string, unknown>} fields @param {string} token
     * @returns {Promise<{ status: "created" | "exists" | "failed", reason: string }>}
     */
    async createDocument(projectId, collection, docId, fields, token) {
      const answer = await call(
        `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents/${collection}?documentId=${encodeURIComponent(docId)}`,
        { method: "POST", token, body: { fields } },
      );
      if (answer.ok) return { status: "created", reason: "" };
      if (answer.status === 409) return { status: "exists", reason: "" };
      return { status: "failed", reason: apiErrorMessage(answer) };
    },
  };
}

/**
 * A short-lived access token from the CLI's own login: refreshed when the
 * refresh token is there, else the stored access token (which may be
 * stale). null when nobody is logged in.
 * @param {ReturnType<typeof createFirebaseCli>} cli
 * @param {ReturnType<typeof createGoogleApi>} api
 * @returns {Promise<string | null>}
 */
export async function mintAccessToken(cli, api) {
  let account;
  try {
    account = await cli.account();
  } catch {
    return null;
  }
  if (account === null) return null;
  return (
    (account.refreshToken !== null ? await api.refreshAccessToken(account.refreshToken) : null) ?? account.accessToken
  );
}

/* ================= the step's parts ================= */

/**
 * Pauses between tries of the calls that follow database creation (about
 * 30s in all). A project minutes old can refuse them at first: on
 * 2026-09-22 a fresh project refused both the rules deploy and the example
 * write right after its database was created, and took the same rules
 * minutes later.
 */
const FRESH_DATABASE_WAITS = [3000, 5000, 8000, 12000];

/** Pauses while an enabled API propagates: seconds, occasionally about 15s. */
const API_ENABLE_WAITS = [3000, 3000, 3000, 3000, 3000, 3000];

/**
 * Make sure the project's `(default)` Firestore database exists: the rules
 * deploy and the whole backend fail without it, and neither project
 * creation nor the console's "add Firebase" creates it. A disabled API is
 * enabled with the CLI's own login, already-exists counts as done, and
 * anything else prints the console link and the rerun.
 * @param {string} projectId
 * @param {{
 *   cli: ReturnType<typeof createFirebaseCli>,
 *   api?: ReturnType<typeof createGoogleApi>,
 *   log?: (line?: string) => void,
 *   sleep?: (ms: number) => Promise<void>,
 * }} deps
 * @returns {Promise<boolean>} true when the database exists
 */
export async function ensureFirestoreDatabase(projectId, { cli, api = createGoogleApi(), log = print, sleep = wait }) {
  /** @returns {Promise<"created" | "exists" | "api-disabled" | "failed">} */
  const attempt = async () => {
    try {
      await cli.firestoreCreateDefault(projectId, "nam5");
      return "created";
    } catch (error) {
      const kind = classifyFirestoreCreateError(error instanceof Error ? error.message : String(error));
      return kind === "already-exists" ? "exists" : kind === "api-disabled" ? "api-disabled" : "failed";
    }
  };
  const outcome = await task(
    "Creating the Firestore database",
    async () => {
      const first = await attempt();
      if (first !== "api-disabled") return first;
      // Every fresh project lands here: the API starts disabled and no CLI command enables it.
      const token = await mintAccessToken(cli, api);
      if (token !== null) await api.enableService(projectId, "firestore.googleapis.com", token);
      return retry(attempt, { done: (result) => result !== "api-disabled", waits: API_ENABLE_WAITS, sleep });
    },
    { done: (result) => (result === "created" ? "Firestore database created" : null), log },
  );
  if (outcome === "created" || outcome === "exists") return true;
  log("  could not create the Firestore database automatically. Enable the API and re-run:");
  log(`    https://console.firebase.google.com/project/${projectId}/firestore`);
  log(`    then: ${RERUN}`);
  return false;
}

/**
 * Deploy backend/functions/firestore.rules right after the database
 * exists. A fresh database denies every read until its rules land, so the
 * background logs permission-denied for broadcasts and the user's
 * entitlements, and the popup never shows a plan. Rules deploy on the
 * Spark plan and need no secret, so this is the one backend piece the
 * wizard ships on its own. A refused deploy is retried quietly through
 * FRESH_DATABASE_WAITS, then left without a word: the API deploy ships the
 * same rules, and the run's Next names them when that deploy did not happen.
 * @param {string} projectId
 * @param {{
 *   cli: ReturnType<typeof createFirebaseCli>,
 *   cwd: string,
 *   log?: (line?: string) => void,
 *   sleep?: (ms: number) => Promise<void>,
 * }} deps
 * @returns {Promise<boolean>} true when the rules are deployed
 */
export async function deployFirestoreRules(projectId, { cli, cwd, log = print, sleep = wait }) {
  const attempt = async () => {
    try {
      await cli.deployRules(projectId, cwd);
      return true;
    } catch {
      return false;
    }
  };
  return task(
    "Deploying the Firestore rules",
    () => retry(attempt, { done: (deployed) => deployed, waits: FRESH_DATABASE_WAITS, sleep }),
    { done: (deployed) => (deployed ? "Firestore rules deployed" : null), log },
  );
}

/**
 * The first broadcast, written by the wizard so the buyer sees the banner
 * pipeline work end to end: one Firestore document, a banner in every open
 * surface, dismissed with its X (guide: /guides/broadcasts/).
 */
export const EXAMPLE_BROADCAST = {
  id: "welcome",
  message: "This banner is a broadcast from your Firestore. Edit or delete it in the console.",
  level: "info",
  link: "https://extensionstart.com/docs/guides/broadcasts/",
};

/**
 * Write the example broadcast (`broadcasts/welcome`) right after the rules
 * deploy, through the Firestore REST API with the CLI's own token. A
 * refused write is retried through FRESH_DATABASE_WAITS; after that it is
 * best-effort: already there counts as done, and a failure prints the
 * API's reason and where to add one by hand, and never blocks setup.
 * @param {string} projectId
 * @param {{
 *   cli: ReturnType<typeof createFirebaseCli>,
 *   api?: ReturnType<typeof createGoogleApi>,
 *   log?: (line?: string) => void,
 *   sleep?: (ms: number) => Promise<void>,
 * }} deps
 * @returns {Promise<"created" | "exists" | "skipped">}
 */
export async function seedExampleBroadcast(projectId, { cli, api = createGoogleApi(), log = print, sleep = wait }) {
  const { id, message, level, link } = EXAMPLE_BROADCAST;
  const manual = `  add one yourself: Firebase console → Firestore → broadcasts collection (${link})`;
  const token = await mintAccessToken(cli, api);
  if (token === null) {
    log("  could not write the example broadcast: no Firebase CLI login");
    log(manual);
    return "skipped";
  }
  const fields = { message: { stringValue: message }, level: { stringValue: level }, link: { stringValue: link } };
  const result = await task(
    "Writing the example broadcast",
    () =>
      retry(() => api.createDocument(projectId, "broadcasts", id, fields, token), {
        done: (written) => written.status !== "failed",
        waits: FRESH_DATABASE_WAITS,
        sleep,
      }),
    {
      done: (written) =>
        written.status === "created"
          ? `Example broadcast written (broadcasts/${id}): the popup shows it; delete it in the console once seen`
          : null,
      log,
    },
  );
  if (result.status === "created") return "created";
  if (result.status === "exists") {
    log(`  example broadcast already there (broadcasts/${id})`);
    return "exists";
  }
  log(`  could not write the example broadcast: ${result.reason}`);
  log(manual);
  return "skipped";
}

/** The project's Firebase Hosting address (web.app; firebaseapp.com serves the same site). */
const hostingSiteUrl = (/** @type {string} */ projectId) => `https://${projectId}.web.app`;

/**
 * Point the extension's Help & support, privacy link, and welcome page at
 * the site this project's Hosting serves, and set the site template's
 * canonical URL, where they still carry the kit's addresses or
 * placeholders: an address the buyer set stays. Needs the site template
 * (its /help/, /privacy/ and /welcome/ pages); without it nothing changes.
 * @param {string} root repo root
 * @param {string} siteUrl e.g. https://my-project.web.app
 * @returns {string[]} what changed, for the log
 */
export function pointLinksAtSite(root, siteUrl) {
  const sitePath = join(root, "apps/site/src/site.ts");
  if (!existsSync(sitePath)) return [];
  /** @type {string[]} */
  const changed = [];
  const configPath = join(root, "apps/extension/site.config.ts");
  const source = readFileSync(configPath, "utf8");
  const kits = (/** @type {string} */ key) => {
    const value = readStringField(source, key);
    return value !== null && (value === "" || KIT_ADDRESS_RE.test(value));
  };
  const result = applyStringFields(source, {
    docs: kits("docs") ? `${siteUrl}/help/` : null,
    privacy: kits("privacy") ? `${siteUrl}/privacy/` : null,
    welcome: kits("welcome") ? `${siteUrl}/welcome/` : null,
  });
  if (result.changed.length > 0) {
    writeFileSync(configPath, result.output);
    changed.push(...result.changed.map((key) => `urls.${key}`));
  }
  const site = readFileSync(sitePath, "utf8");
  if (/example\.com/.test(readStringField(site, "url") ?? "")) {
    writeFileSync(sitePath, applyStringFields(site, { url: siteUrl }).output);
    changed.push("the site's URL");
  }
  return changed;
}

/**
 * Deploy this project's Firebase Hosting (backend/firebase-hosting): the
 * website template at the root and the hosted pages next to it, staged by
 * its predeploy. Hosting needs no Blaze plan, so the website is live from
 * the Firebase step on. Never throws: a failure prints the command to
 * deploy later.
 * @param {string} root repo root
 * @param {string} projectId
 * @param {{
 *   cli: { deployHosting: (projectId: string, cwd: string) => Promise<void> | void },
 *   log?: (line: string) => void,
 *   linked?: boolean,
 * }} deps linked: the extension's links were just pointed at the site
 * @returns {Promise<boolean>} deployed
 */
export async function deployHostingSite(root, projectId, { cli, log = print, linked = false }) {
  const withSite = existsSync(join(root, "apps/site/package.json"));
  try {
    await task(
      withSite ? "Deploying your website" : "Deploying the hosted pages",
      async () => cli.deployHosting(projectId, join(root, "backend/firebase-hosting")),
      {
        done: withSite
          ? `Website live at ${hostingSiteUrl(projectId)}${linked ? " (the extension's Help, privacy and welcome links open it)" : ""}`
          : "Hosted pages deployed",
        failed: null,
        log,
      },
    );
    return true;
  } catch (error) {
    const reason = (error instanceof Error ? error.message : String(error)).split("\n")[0];
    log(`  ${withSite ? "website" : "hosted pages"} not deployed (${reason})`);
    log("    later: cd backend/firebase-hosting && firebase deploy --only hosting");
    return false;
  }
}

/**
 * What the console still needs for sign-in, read through the APIs, and the
 * part the API can do itself: Email/Password (and Anonymous when the
 * extension runs anonymous-first) is switched on here. Google stays a
 * console step (it needs the OAuth consent screen), and Blaze needs a
 * card. A field that could not be read is null, and the checklist shows
 * its step.
 * @param {string} projectId
 * @param {{
 *   cli: ReturnType<typeof createFirebaseCli>,
 *   api?: ReturnType<typeof createGoogleApi>,
 *   anonymous?: boolean,
 *   log?: (line?: string) => void,
 * }} deps
 * @returns {Promise<{ email: boolean | null, anonymous: boolean | null, google: boolean | null, clientId: string | null, blaze: boolean | null }>}
 */
export async function checkSignInReadiness(
  projectId,
  { cli, api = createGoogleApi(), anonymous = false, log = print },
) {
  const token = await mintAccessToken(cli, api);
  if (token === null) return { email: null, anonymous: null, google: null, clientId: null, blaze: null };
  let config = await api.authConfig(projectId, token);
  const wanted = (/** @type {{ email: boolean, anonymous: boolean } | null} */ c) =>
    c !== null && c.email && (!anonymous || c.anonymous);
  if (!wanted(config)) {
    if (await api.enableEmailAuth(projectId, token, { anonymous })) config = await api.authConfig(projectId, token);
    // Still off: the checklist's first step names it with the link.
    if (wanted(config))
      log(`  ${color.ok("✓")} Email/Password${anonymous ? " and Anonymous" : ""} sign-in switched on`);
  }
  const google = await api.googleIdp(projectId, token);
  return {
    email: config?.email ?? null,
    anonymous: config?.anonymous ?? null,
    google: google?.enabled ?? null,
    clientId: google?.enabled === true ? google.clientId : null,
    blaze: await api.billingEnabled(projectId, token),
  };
}

/**
 * The CLI is installed and logged in (logging in when the buyer says so).
 * Returns null when it is, else the reason it is not, after saying what
 * to run.
 * @param {ReturnType<typeof createFirebaseCli>} cli
 * @param {{ confirm: Function } | null} prompter
 * @param {(line?: string) => void} log
 */
async function ensureLogin(cli, prompter, log) {
  if ((await cli.version()) === null) {
    log("The `firebase` CLI is not installed. Install it, sign in, then re-run:");
    log("  npm i -g firebase-tools");
    log("  firebase login --reauth");
    log(`  ${RERUN}`);
    return "cli-missing";
  }
  try {
    if ((await cli.account()) !== null) return null;
  } catch {
    // An unreadable login reads as logged out.
  }
  if (!prompter || !(await prompter.confirm("Not logged in to Firebase. Run `firebase login` now?", true))) {
    log(`Not logged in to Firebase: run \`firebase login --reauth\`, then: ${RERUN}`);
    return "not-logged-in";
  }
  try {
    cli.login();
    return null;
  } catch {
    log(`Login failed. Run \`firebase login --reauth\` yourself, then: ${RERUN}`);
    return "login-failed";
  }
}

/**
 * The project the step sets up: `--firebase-project` (created with
 * `--firebase-create`), else asked: a new one, or one of the account's.
 * @param {{
 *   prompter: { ask: Function, select: Function } | null,
 *   args: { firebaseProject?: string | null, firebaseCreate?: boolean },
 *   cli: ReturnType<typeof createFirebaseCli>,
 *   log: (line?: string) => void,
 *   siteName: string | null,
 * }} deps
 * @returns {Promise<{ projectId: string } | { reason: string }>}
 */
async function pickProject({ prompter, args, cli, log, siteName }) {
  /** @param {string} id @param {string} displayName */
  const create = (id, displayName) =>
    task("Creating the Firebase project", () => cli.projectsCreate(id, displayName), {
      done: `Firebase project ${id} created`,
      failed: null,
      log,
    });
  if (args.firebaseProject != null) {
    const invalid = validateProjectId(args.firebaseProject);
    if (invalid) {
      log(`Invalid --firebase-project id: ${invalid}`);
      return { reason: "bad-project-id" };
    }
    if (args.firebaseCreate) await create(args.firebaseProject, siteName ?? args.firebaseProject);
    return { projectId: args.firebaseProject };
  }
  if (!prompter) {
    log("Headless Firebase setup needs --firebase-project <id> (add --firebase-create to create it).");
    return { reason: "no-project" };
  }
  const mode = await prompter.select(
    "\nFirebase project",
    [
      { name: "create", hint: "create a new Firebase project from here" },
      { name: "existing", hint: "pick one of your existing projects" },
    ],
    "create",
  );
  if (mode === "create") {
    // Three tries: piped input must not loop forever.
    for (let tries = 0; tries < 3; tries++) {
      const id = (await prompter.ask("Project id (lowercase letters, digits, hyphens; 6-30 chars)", "")).trim();
      const invalid = validateProjectId(id);
      if (invalid === null) {
        await create(id, await prompter.ask("Display name", siteName ?? id));
        return { projectId: id };
      }
      log(`  ${invalid}`);
    }
    log(`Giving up after 3 invalid ids. Re-run: ${RERUN}`);
    return { reason: "bad-project-id" };
  }
  const projects = await task("Reading your Firebase projects", () => cli.projectsList(), {
    done: null,
    failed: null,
    log,
  });
  if (projects.length === 0) {
    log('No Firebase projects on this account yet: re-run and choose "create".');
    return { reason: "no-projects" };
  }
  const projectId = await prompter.select(
    "\nWhich project?",
    projects.map((p) => ({ name: p.projectId, hint: p.displayName })),
    projects[0].projectId,
  );
  return { projectId };
}

/**
 * The project's web app config, written into utils/firebase.ts and the
 * hosted sign-in page, both .firebaserc files, and apps/extension/.env.
 * False when the buyer keeps a config utils/firebase.ts already has.
 * @param {string} root
 * @param {string} projectId
 * @param {{ prompter: { confirm: Function } | null, cli: ReturnType<typeof createFirebaseCli>, log: (line?: string) => void, siteName: string | null }} deps
 */
async function writeConfig(root, projectId, { prompter, cli, log, siteName }) {
  const config = await task(
    "Reading the web app config",
    async () => {
      const apps = await cli.appsListWeb(projectId);
      const appId = apps.length > 0 ? apps[0].appId : await cli.appsCreateWeb(projectId, siteName ?? projectId);
      return cli.sdkConfig(projectId, appId);
    },
    { done: null, failed: null, log },
  );
  const firebaseTs = join(root, CONFIG_FILES.firebaseTs);
  const source = readFileSync(firebaseTs, "utf8");
  const question = `${CONFIG_FILES.firebaseTs} already has a Firebase config: overwrite it with ${projectId}?`;
  if (configState(source) === "configured" && prompter && !(await prompter.confirm(question, true))) {
    log("Left as it is: nothing was written.");
    return false;
  }
  await task(
    "Writing the Firebase config",
    async () => {
      writeFileSync(firebaseTs, applyFirebaseConfig(source, config).output);
      const popup = join(root, CONFIG_FILES.signInPopup);
      writeFileSync(popup, applyFirebaseConfig(readFileSync(popup, "utf8"), config).output);
      for (const rc of [CONFIG_FILES.functionsRc, CONFIG_FILES.hostingRc]) {
        const path = join(root, rc);
        writeFileSync(path, applyFirebaserc(existsSync(path) ? readFileSync(path, "utf8") : null, projectId));
        // Best-effort: .firebaserc alone is right on a fresh machine (createFirebaseCli use()).
        try {
          await cli.use(projectId, dirname(path));
        } catch {
          log(
            `  note: could not run \`firebase use\` in ${dirname(rc)}; if deploys target the wrong project, run it there yourself`,
          );
        }
      }
      writeEnvFile(root, CONFIG_FILES.env, deriveEnvValues(projectId));
    },
    { done: "Firebase config written to the extension and the backend", failed: null, log },
  );
  return true;
}

/**
 * What the console still needs: read it, switch on what the API can, write
 * the Google client id when Firebase has one (or the buyer pastes it), and
 * list the rest.
 * @param {string} root
 * @param {string} projectId
 * @param {{ prompter: { ask: Function } | null, cli: ReturnType<typeof createFirebaseCli>, api: ReturnType<typeof createGoogleApi>, log: (line?: string) => void }} deps
 */
async function finishInConsole(root, projectId, { prompter, cli, api, log }) {
  const env = readFileSync(join(root, CONFIG_FILES.env), "utf8");
  const anonymous = readEnv(env, "WXT_ANONYMOUS_AUTH") === "true";
  const inEnv = readEnv(env, "WXT_GOOGLE_OAUTH_CLIENT_ID") ?? "";
  // A client id in .env means an earlier run set up the redirect URI: the
  // one console step no API can see is taken as done.
  const clientIdInEnv = inEnv !== "" && validateOauthClientId(inEnv) === null;
  const readiness = await task(
    "Reading what the console still needs",
    () => checkSignInReadiness(projectId, { cli, api, anonymous, log }),
    { done: null, failed: null, log },
  );
  const writeClientId = (/** @type {string} */ id) => {
    writeEnvFile(root, CONFIG_FILES.env, { WXT_GOOGLE_OAUTH_CLIENT_ID: id });
    log(`  ${color.ok("✓")} Google client id written to ${CONFIG_FILES.env}`);
  };
  if (!clientIdInEnv && readiness.clientId !== null) writeClientId(readiness.clientId);
  const id = extensionId(root, log);
  log("");
  const state = { ...readiness, clientIdInEnv };
  for (const line of buildChecklist(projectId, { extensionId: id ?? undefined, anonymous, state }, color)) log(line);
  if (prompter && !clientIdInEnv && readiness.clientId === null) {
    const pasted = await askOauthClientId(prompter, RERUN, log);
    if (pasted !== null) writeClientId(pasted);
  }
}

/**
 * Run the Firebase setup step. Interactive when a prompter is given;
 * headless with `--firebase-project` (and `--firebase-create` to create it).
 * @param {string} root repo root
 * @param {{
 *   prompter: { ask: Function, confirm: Function, select: Function } | null,
 *   args: { firebaseProject?: string | null, firebaseCreate?: boolean },
 *   log?: (line?: string) => void,
 *   cli?: ReturnType<typeof createFirebaseCli>,
 *   api?: ReturnType<typeof createGoogleApi>,
 *   sleep?: (ms: number) => Promise<void>,
 * }} deps
 * @returns {Promise<{ ok: boolean, projectId?: string, reason?: string, rules?: boolean, hosting?: boolean }>}
 *   ok: the project is ready for the payments step. A failure after the
 *   project is known carries its id (reason "no-database": the config is
 *   written, the Firestore database is not there). rules and hosting: what
 *   this run deployed (the API deploy ships the rules when they are not).
 */
export async function runFirebaseSetup(
  root,
  { prompter, args, log = print, cli = createFirebaseCli(), api = createGoogleApi(), sleep = wait },
) {
  const notReady = await ensureLogin(cli, prompter, log);
  if (notReady !== null) return { ok: false, reason: notReady };
  try {
    const siteName = readSiteField(root, "name");
    const picked = await pickProject({ prompter, args, cli, log, siteName });
    if (!("projectId" in picked)) return { ok: false, reason: picked.reason };
    const { projectId } = picked;
    if (!(await writeConfig(root, projectId, { prompter, cli, log, siteName }))) {
      return { ok: false, reason: "declined-overwrite" };
    }

    const database = await ensureFirestoreDatabase(projectId, { cli, api, log, sleep });
    let rules = false;
    if (database) {
      rules = await deployFirestoreRules(projectId, { cli, cwd: join(root, "backend/functions"), log, sleep });
      await seedExampleBroadcast(projectId, { cli, api, log, sleep });
    }

    // The links first, so the deployed site already carries its own canonical URL.
    const linked = pointLinksAtSite(root, hostingSiteUrl(projectId));
    const hosting = await deployHostingSite(root, projectId, { cli, log, linked: linked.length > 0 });
    if (!hosting && linked.length > 0)
      log(`  ${linked.join(", ")} → ${hostingSiteUrl(projectId)} (once it is deployed)`);

    await finishInConsole(root, projectId, { prompter, cli, api, log });

    if (!database) {
      // The config and the checklist are done; the backend needs the database.
      log(`\nFirebase project ${projectId} is configured, but it has no Firestore database yet: create it`);
      log(`  (https://console.firebase.google.com/project/${projectId}/firestore), then: ${RERUN}`);
      return { ok: false, projectId, reason: "no-database" };
    }
    return { ok: true, projectId, rules, hosting };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    log(`\nFirebase setup failed: ${message}`);
    log(
      /credentials are no longer valid|--reauth/i.test(message)
        ? `Your login has expired: run \`firebase login --reauth\`, then: ${RERUN}`
        : "A stale login is the most common cause (`firebase login --reauth`); firebase-debug.log has\n" +
            `details when the CLI wrote one. Fixed? Re-run: ${RERUN}`,
    );
    return { ok: false, reason: "cli-error" };
  }
}
