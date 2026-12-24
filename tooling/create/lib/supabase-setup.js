/**
 * The Supabase project step, the twin of firebase-setup.js on the
 * Management API (https://api.supabase.com) instead of a CLI. It creates
 * or picks a project, waits for it to come up, writes its URL and
 * publishable key into apps/extension/.env, applies the kit's migrations,
 * deploys the Edge Function, and switches on the auth settings the
 * extension needs (anonymous sign-ins, manual linking, confirmed emails,
 * the extension's redirect URL). It ends on a checklist of only the
 * dashboard steps still open. Google sign-in needs an OAuth client that
 * you create in Google Cloud; its id and secret reach the project
 * through the same API.
 *
 * The access token comes from `supabase login` (the CLI's keychain entry or
 * its ~/.supabase/access-token file), from SUPABASE_ACCESS_TOKEN, or is
 * pasted once. It stays in memory and is never written or printed.
 */
import { randomBytes } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, relative } from "node:path";
import process from "node:process";

import { apiErrorMessage, askOauthClientId, extensionId, request, retry, wait, writeEnvFile } from "./cloud.js";
import { readEnv } from "./env-file.js";
import { redirectUri } from "./extension-key.js";
import { PLAIN, print, renderChecklist, task } from "./output.js";
import { color } from "./prompts.js";
import { run } from "./run.js";
import { readSiteField } from "./site-config.js";

export const TOKENS_URL = "https://supabase.com/dashboard/account/tokens";
export const RERUN = "pnpm create extstart --supabase";

/** Repo-relative paths the step reads and writes. */
const PATHS = {
  env: "apps/extension/.env",
  migrations: "backend/supabase/migrations",
  functionDir: "backend/supabase/functions/api",
  configToml: "backend/supabase/config.toml",
};
/**
 * How the Supabase CLI names the function's files when it uploads them:
 * relative to backend/ (the folder that holds ./supabase), with forward
 * slashes. The bundler resolves relative imports between the uploaded files
 * by these names, so the entrypoint carries the same prefix.
 */
export const FUNCTION_REMOTE_PREFIX = "supabase/functions/api";

/**
 * A Supabase personal access token: `sbp_` and 40 hex digits, the CLI's own
 * pattern (oauth_ and v0_ variants exist). Returns what is wrong, or null.
 * @param {string} token
 */
export function validateAccessToken(token) {
  if (typeof token !== "string" || token === "") return "No token given.";
  if (/\s/.test(token)) return "The token contains whitespace; paste only the token.";
  if (!/^sbp_(oauth_|v0_)?[a-f0-9]{40}$/.test(token)) {
    return "That does not look like a Supabase access token (sbp_ followed by 40 hex digits).";
  }
  return null;
}

/**
 * A project ref: the 20 lowercase letters in https://<ref>.supabase.co.
 * @param {string} ref
 */
export function validateProjectRef(ref) {
  if (typeof ref !== "string" || !/^[a-z]{20}$/.test(ref)) {
    return "Project refs are 20 lowercase letters (the id in https://<ref>.supabase.co).";
  }
  return null;
}

/** @param {string} name */
export function validateProjectName(name) {
  const trimmed = typeof name === "string" ? name.trim() : "";
  if (trimmed === "") return "The project needs a name.";
  if (trimmed.length > 64) return "Project names are at most 64 characters.";
  return null;
}

/** The regions the Management API accepts, with the city for the menu. */
const REGIONS = [
  { name: "us-east-1", hint: "N. Virginia" },
  { name: "us-east-2", hint: "Ohio" },
  { name: "us-west-1", hint: "N. California" },
  { name: "us-west-2", hint: "Oregon" },
  { name: "ca-central-1", hint: "Canada" },
  { name: "sa-east-1", hint: "São Paulo" },
  { name: "eu-west-1", hint: "Ireland" },
  { name: "eu-west-2", hint: "London" },
  { name: "eu-west-3", hint: "Paris" },
  { name: "eu-central-1", hint: "Frankfurt" },
  { name: "eu-central-2", hint: "Zurich" },
  { name: "eu-north-1", hint: "Stockholm" },
  { name: "ap-south-1", hint: "Mumbai" },
  { name: "ap-southeast-1", hint: "Singapore" },
  { name: "ap-southeast-2", hint: "Sydney" },
  { name: "ap-northeast-1", hint: "Tokyo" },
  { name: "ap-northeast-2", hint: "Seoul" },
  { name: "ap-east-1", hint: "Hong Kong" },
];
export const DEFAULT_REGION = "us-east-1";

/** @param {string} region */
export function validateRegion(region) {
  return REGIONS.some((r) => r.name === region)
    ? null
    : `Unknown region "${region}". One of: ${REGIONS.map((r) => r.name).join(", ")}`;
}

/** @param {string} ref */
export const projectUrl = (ref) => `https://${ref}.supabase.co`;
/** Where the Google OAuth client must send the browser back to. @param {string} ref */
export const authCallbackUrl = (ref) => `${projectUrl(ref)}/auth/v1/callback`;
/** The API's page where the link in a confirmation email ends (functions/api/app.ts). @param {string} ref */
export const confirmedUrl = (ref) => `${projectUrl(ref)}/functions/v1/api/return/confirmed`;
/** @param {string} ref */
const dashboardUrl = (ref) => `https://supabase.com/dashboard/project/${ref}`;

/**
 * The .env values a project ref decides: the stack switch, the project URL
 * and the Edge Function's base URL. The publishable key comes from the API.
 * @param {string} ref
 */
export function deriveEnvValues(ref) {
  return {
    WXT_BACKEND: "supabase",
    WXT_SUPABASE_URL: projectUrl(ref),
    WXT_API_URL: `${projectUrl(ref)}/functions/v1/api`,
  };
}

/**
 * The key the extension embeds, from the api-keys response: the publishable
 * key when the project has one, else the legacy anon key. Both are public
 * by design; row level security is what protects the data.
 * @param {Array<{ name?: string, type?: string | null, api_key?: string }>} keys
 * @returns {string | null}
 */
export function pickAnonKey(keys) {
  if (!Array.isArray(keys)) return null;
  const usable = (k) => typeof k?.api_key === "string" && k.api_key !== "";
  const publishable = keys.find((k) => k?.type === "publishable" && usable(k));
  if (publishable) return publishable.api_key;
  const anon = keys.find((k) => k?.name === "anon" && usable(k));
  return anon ? anon.api_key : null;
}

/**
 * The ref an apps/extension/.env already points at (WXT_SUPABASE_URL), or
 * null when the line is empty, missing, or not a supabase.co URL.
 * @param {string | null} source
 */
export function refFromEnv(source) {
  if (source === null) return null;
  const value = readEnv(source, "WXT_SUPABASE_URL") ?? "";
  return /^https:\/\/([a-z]{20})\.supabase\.co\/?$/.exec(value)?.[1] ?? null;
}

/**
 * Add a URI to the auth config's redirect allowlist (one comma-separated
 * string) once, keeping every existing entry.
 * @param {string | null | undefined} current
 * @param {string} uri
 */
export function mergeAllowList(current, uri) {
  const entries = (current ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s !== "");
  if (!entries.includes(uri)) entries.push(uri);
  return entries.join(",");
}

/**
 * A database password for a project the wizard creates: 32 letters and
 * digits. It is never printed (a headless run's CI log would keep it) and
 * never saved: the kit never connects to Postgres directly, and the
 * dashboard resets it when you need one.
 * @param {(size: number) => Buffer} [random]
 */
export function generateDbPassword(random = randomBytes) {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
  const bytes = random(32);
  let out = "";
  for (let i = 0; i < 32; i++) out += alphabet[bytes[i] % alphabet.length];
  return out;
}

/**
 * `<version>_<name>.sql` as the Supabase CLI names migrations.
 * @param {string} fileName
 * @returns {{ version: string, name: string } | null}
 */
export function parseMigrationFile(fileName) {
  const m = /^(\d{14})_([\w-]+)\.sql$/.exec(fileName);
  return m ? { version: m[1], name: m[2] } : null;
}

/**
 * The kit's migrations, oldest first.
 * @param {string} root repo root
 * @returns {Array<{ version: string, name: string, path: string }>}
 */
export function listMigrations(root) {
  const dir = join(root, PATHS.migrations);
  return readdirSync(dir)
    .map((file) => ({ parsed: parseMigrationFile(file), path: join(dir, file) }))
    .filter((entry) => entry.parsed !== null)
    .map((entry) => ({ .../** @type {{ version: string, name: string }} */ (entry.parsed), path: entry.path }))
    .sort((a, b) => a.version.localeCompare(b.version));
}

/**
 * The local migrations the project has not recorded yet.
 * @template {{ version: string }} T
 * @param {T[]} local
 * @param {Array<{ version: string | number }>} applied the project's migration history
 * @returns {T[]}
 */
export function pendingMigrations(local, applied) {
  const done = new Set((applied ?? []).map((m) => String(m.version)));
  return local.filter((m) => !done.has(m.version));
}

const FUNCTION_EXTENSIONS = /\.(tsx?|m?js|jsonc?)$/;

/**
 * Every source file of the Edge Function, with the name the upload gives
 * it, in sorted order so the upload is the same every time.
 * @param {string} root repo root
 * @returns {Array<{ path: string, remote: string }>}
 */
export function listFunctionFiles(root) {
  const dir = join(root, PATHS.functionDir);
  /** @type {Array<{ path: string, remote: string }>} */
  const files = [];
  const walk = (/** @type {string} */ current) => {
    for (const entry of readdirSync(current).sort()) {
      if (entry === "node_modules" || entry.startsWith(".")) continue;
      const path = join(current, entry);
      if (statSync(path).isDirectory()) walk(path);
      else if (FUNCTION_EXTENSIONS.test(entry)) {
        files.push({ path, remote: `${FUNCTION_REMOTE_PREFIX}/${relative(dir, path).split("\\").join("/")}` });
      }
    }
  };
  walk(dir);
  return files;
}

/**
 * `verify_jwt` for the api function, from backend/supabase/config.toml. The
 * kit ships false, and a missing entry means false too: the API checks
 * tokens itself, and the payment webhook carries no Supabase token.
 * @param {string} tomlSource
 */
export function verifyJwtFromConfig(tomlSource) {
  const section = /\[functions\.api\]([\s\S]*?)(?=\n\[|$)/.exec(tomlSource)?.[1] ?? "";
  return /^\s*verify_jwt\s*=\s*(true|false)/m.exec(section)?.[1] === "true";
}

/**
 * The multipart body of a function deploy, as the CLI sends it: one
 * `metadata` field and one `file` part per source file.
 * @param {Array<{ path: string, remote: string }>} files
 * @param {{ verifyJwt: boolean }} opts
 * @param {(path: string) => Buffer | string} [read]
 */
export function buildDeployForm(files, { verifyJwt }, read = (path) => readFileSync(path)) {
  const form = new FormData();
  const metadata = { name: "api", entrypoint_path: `${FUNCTION_REMOTE_PREFIX}/index.ts`, verify_jwt: verifyJwt };
  form.append("metadata", JSON.stringify(metadata));
  for (const file of files) {
    form.append("file", new Blob([read(file.path)], { type: "application/typescript" }), file.remote);
  }
  return form;
}

/**
 * The dashboard steps no API can do (the Google OAuth client lives in
 * Google Cloud) or that failed through the API, each linked to its screen,
 * and only while open. Unknown (null or missing) counts as open.
 * @param {string} ref
 * @param {{ extensionId?: string, state?: { google?: boolean | null, anonKeyInEnv?: boolean | null, redirectAllowed?: boolean | null, mailSender?: boolean | null } }} [opts]
 * @param {import("./output.js").Palette} [c]
 * @returns {string[]}
 */
export function buildChecklist(ref, opts = {}, c = PLAIN) {
  const state = opts.state ?? {};
  const uri = opts.extensionId ? redirectUri(opts.extensionId) : "https://<extension-id>.chromiumapp.org/";
  /** @type {import("./output.js").ChecklistItem[]} */
  const items = [];
  if (state.google !== true) {
    items.push({
      title: "Create a Google OAuth client for sign-in",
      hint: "Google Cloud, any project of yours",
      link: "https://console.cloud.google.com/apis/credentials",
      bullets: [
        [
          "Create credentials → OAuth client ID → Web application. Authorized redirect URI:",
          `  ${c.accent(authCallbackUrl(ref))}`,
        ],
        [
          `Paste its Client ID and Client secret below (or rerun --supabase): the wizard switches`,
          "Google on in your project with them. While the consent screen is in Testing, add",
          "yourself as a test user.",
        ],
      ],
    });
  }
  if (state.anonKeyInEnv !== true) {
    items.push({
      title: "Copy the publishable key into .env",
      hint: "the API did not return it",
      link: `${dashboardUrl(ref)}/settings/api-keys`,
      bullets: [[`Paste it into ${PATHS.env} as ${c.bold("WXT_SUPABASE_ANON_KEY")}.`]],
    });
  }
  if (state.redirectAllowed !== true) {
    items.push({
      title: "Allow the extension's redirect URL",
      hint: "the auth config update did not go through",
      link: `${dashboardUrl(ref)}/auth/url-configuration`,
      bullets: [
        ["Redirect URLs → Add URL:", `  ${c.accent(uri)}`],
        ["Site URL, where the link in a confirmation email ends:", `  ${c.accent(confirmedUrl(ref))}`],
        ["Also under Authentication → Sign In / Providers: allow anonymous sign-ins and manual linking."],
      ],
    });
  }
  if (state.mailSender !== true) {
    items.push({
      title: "Connect your own email service before you launch",
      hint: "SMTP: Resend, Postmark, Amazon SES, Brevo",
      link: `${dashboardUrl(ref)}/auth/smtp`,
      bullets: [
        [
          "Supabase's built-in one writes only to members of your Supabase team, two emails an hour:",
          "nobody else can confirm an account or reset a password. Google sign-in needs no email.",
        ],
        ["Connected? Rerun --supabase: it puts the code into the password reset email."],
      ],
    });
  }
  return renderChecklist(
    items,
    {
      one: "step outside the wizard.",
      many: "steps outside the wizard.",
      none: [
        "Nothing left in the dashboard:",
        "Google sign-in, the keys, the redirect URL and your email service are all set.",
      ],
    },
    c,
  );
}

const TOKEN_SOURCES = {
  env: "SUPABASE_ACCESS_TOKEN",
  keychain: "supabase login (keychain)",
  file: "supabase login (~/.supabase/access-token)",
};

/**
 * The token `supabase login` saved: in the OS keychain (on macOS, service
 * "Supabase CLI", account "access-token"), or without a keychain in the
 * file ~/.supabase/access-token. SUPABASE_ACCESS_TOKEN wins over both, as
 * it does for the CLI. Never throws, and never prints the value.
 * @param {{ env?: NodeJS.ProcessEnv, exec?: typeof run, platform?: string, home?: string }} [deps]
 * @returns {{ token: string, source: keyof typeof TOKEN_SOURCES } | { token: null, source: null }}
 */
export function readCliToken({ env = process.env, exec = run, platform = process.platform, home = homedir() } = {}) {
  const fromEnv = env.SUPABASE_ACCESS_TOKEN?.trim();
  if (fromEnv !== undefined && validateAccessToken(fromEnv) === null) return { token: fromEnv, source: "env" };
  if (platform === "darwin") {
    try {
      const out = String(
        exec("security", ["find-generic-password", "-s", "Supabase CLI", "-a", "access-token", "-w"], {
          encoding: "utf8",
          stdio: ["ignore", "pipe", "ignore"],
          timeout: 3000,
        }),
      ).trim();
      if (validateAccessToken(out) === null) return { token: out, source: "keychain" };
    } catch {
      // No keychain entry (or no `security` command): try the file.
    }
  }
  try {
    const file = readFileSync(join(home, ".supabase", "access-token"), "utf8").trim();
    if (validateAccessToken(file) === null) return { token: file, source: "file" };
  } catch {
    // no file
  }
  return { token: null, source: null };
}

/**
 * What the wizard reads while you answer the first questions: is a
 * token saved on this machine, and where.
 * @param {Parameters<typeof readCliToken>[0]} [deps]
 */
export function supabasePreflight(deps) {
  const { token, source } = readCliToken(deps);
  return { found: token !== null, source };
}

/**
 * The Management API token: `given` (the project step's, in the same run),
 * else supabase login's or SUPABASE_ACCESS_TOKEN, else one paste. A
 * headless run says where it came from.
 * @param {{
 *   prompter: { secret: Function } | null,
 *   log: (line?: string) => void,
 *   rerun: string,
 *   env?: NodeJS.ProcessEnv,
 *   exec?: typeof run,
 *   given?: string | null,
 * }} deps
 * @returns {Promise<{ token: string, reason?: undefined } | { token: null, reason: "no-token" | "bad-token" }>}
 */
export async function accessToken({ prompter, log, rerun, env, exec, given = null }) {
  if (given !== null) return { token: given };
  const found = readCliToken({ env, exec });
  if (found.token !== null) {
    if (!prompter) log(`  Supabase access token from ${TOKEN_SOURCES[found.source]}`);
    return { token: found.token };
  }
  if (!prompter) {
    log(
      `No Supabase access token. Run \`supabase login\`, or export SUPABASE_ACCESS_TOKEN (from ${TOKENS_URL}), then: ${rerun}`,
    );
    return { token: null, reason: "no-token" };
  }
  const pasted = await prompter.secret(
    "\nSupabase access token",
    `sbp_… from ${TOKENS_URL} (or run supabase login first)`,
  );
  if (pasted === "") {
    log(`No token given. Run \`supabase login\`, or generate one at ${TOKENS_URL}, then: ${rerun}`);
    return { token: null, reason: "no-token" };
  }
  const invalid = validateAccessToken(pasted);
  if (invalid === null) return { token: pasted };
  log(`  ${invalid}`);
  log(`  then: ${rerun}`);
  return { token: null, reason: "bad-token" };
}

/**
 * The Management API calls the step makes. Every call answers
 * `{ ok, status, data }` and never throws (see request in cloud.js).
 * @param {typeof fetch} [fetchImpl]
 */
export function createSupabaseApi(fetchImpl = fetch) {
  /**
   * @param {string} token @param {string} method @param {string} path
   * @param {{ body?: unknown, headers?: Record<string, string> }} [opts]
   */
  const call = (token, method, path, { body, headers } = {}) =>
    request(`https://api.supabase.com${path}`, { method, token, body, headers, fetchImpl });
  return {
    listOrganizations: (/** @type {string} */ token) => call(token, "GET", "/v1/organizations"),
    listProjects: (/** @type {string} */ token) => call(token, "GET", "/v1/projects"),
    /** @param {string} token @param {{ name: string, organizationSlug: string, region: string, dbPass: string }} p */
    createProject: (token, { name, organizationSlug, region, dbPass }) =>
      call(token, "POST", "/v1/projects", {
        body: { name, organization_slug: organizationSlug, region, db_pass: dbPass },
      }),
    getProject: (/** @type {string} */ token, /** @type {string} */ ref) => call(token, "GET", `/v1/projects/${ref}`),
    apiKeys: (/** @type {string} */ token, /** @type {string} */ ref) =>
      call(token, "GET", `/v1/projects/${ref}/api-keys?reveal=true`),
    listMigrations: (/** @type {string} */ token, /** @type {string} */ ref) =>
      call(token, "GET", `/v1/projects/${ref}/database/migrations`),
    /** @param {string} token @param {string} ref @param {{ version: string, name: string, query: string }} m */
    applyMigration: (token, ref, { version, name, query }) =>
      call(token, "POST", `/v1/projects/${ref}/database/migrations`, {
        body: { query, name: `${version}_${name}` },
        headers: { "Idempotency-Key": `${ref}-${version}` },
      }),
    getAuthConfig: (/** @type {string} */ token, /** @type {string} */ ref) =>
      call(token, "GET", `/v1/projects/${ref}/config/auth`),
    /** @param {string} token @param {string} ref @param {Record<string, unknown>} body */
    patchAuthConfig: (token, ref, body) => call(token, "PATCH", `/v1/projects/${ref}/config/auth`, { body }),
    /** @param {string} token @param {string} ref @param {Array<{ name: string, value: string }>} secrets */
    setSecrets: (token, ref, secrets) => call(token, "POST", `/v1/projects/${ref}/secrets`, { body: secrets }),
    /** @param {string} token @param {string} ref @param {FormData} form */
    deployFunction: (token, ref, form) =>
      call(token, "POST", `/v1/projects/${ref}/functions/deploy?slug=api`, { body: form }),
  };
}

/** What a project's status means for the step; any other status is still starting. */
const PROJECT_STATES = /** @type {Record<string, "ready" | "paused" | "failed">} */ ({
  ACTIVE_HEALTHY: "ready",
  INACTIVE: "paused",
  PAUSING: "paused",
  PAUSE_FAILED: "paused",
  INIT_FAILED: "failed",
  REMOVED: "failed",
  RESTORE_FAILED: "failed",
});

/**
 * Poll a project until it is up. A new project takes a minute or two. A
 * paused one (the free plan pauses after a week idle) must be restored in
 * the dashboard.
 * @param {string} token @param {string} ref
 * @param {{ api: ReturnType<typeof createSupabaseApi>, sleep?: (ms: number) => Promise<void>, attempts?: number, intervalMs?: number }} deps
 * @returns {Promise<"ready" | "paused" | "failed" | "timeout">}
 */
export async function waitForProject(token, ref, { api, sleep = wait, attempts = 60, intervalMs = 5000 }) {
  const poll = async () => {
    const answer = await api.getProject(token, ref);
    return (answer.ok && PROJECT_STATES[answer.data?.status]) || "starting";
  };
  const state = await retry(poll, {
    done: (s) => s !== "starting",
    waits: Array(attempts - 1).fill(intervalMs),
    sleep,
  });
  return state === "starting" ? "timeout" : state;
}

/**
 * Apply the kit's migrations the project has not recorded yet, through the
 * history table `supabase db push` uses, so the CLI and the wizard agree
 * on what is applied. An unreadable history counts as empty; a migration
 * that is already there then fails with the database's reason.
 * @param {string} token @param {string} ref @param {string} root
 * @param {{ api: ReturnType<typeof createSupabaseApi>, log?: (line?: string) => void }} deps
 * @returns {Promise<{ ok: boolean, applied: number, skipped: number }>}
 */
export async function applySchema(token, ref, root, { api, log = print }) {
  const local = listMigrations(root);
  const plural = (/** @type {number} */ n) => `${n} migration${n === 1 ? "" : "s"}`;
  const outcome = await task(
    "Applying the schema",
    async () => {
      const history = await api.listMigrations(token, ref);
      const pending = pendingMigrations(local, history.ok && Array.isArray(history.data) ? history.data : []);
      const skipped = local.length - pending.length;
      let applied = 0;
      for (const migration of pending) {
        const query = readFileSync(migration.path, "utf8");
        const result = await api.applyMigration(token, ref, { ...migration, query });
        if (!result.ok) return { ok: false, applied, skipped, failed: { migration, result } };
        applied++;
      }
      return { ok: true, applied, skipped, failed: null };
    },
    {
      done: ({ ok, applied, skipped }) =>
        !ok
          ? null
          : applied > 0
            ? `Schema applied (${plural(applied)}${skipped > 0 ? `, ${skipped} already there` : ""})`
            : `Schema already applied (${plural(skipped)})`,
      log,
    },
  );
  if (outcome.failed !== null) {
    const { migration, result } = outcome.failed;
    log(`  could not apply ${migration.version}_${migration.name}.sql: ${apiErrorMessage(result)}`);
    log(`  apply it yourself: cd backend && supabase link --project-ref ${ref} && supabase db push`);
  }
  return { ok: outcome.ok, applied: outcome.applied, skipped: outcome.skipped };
}

/**
 * Deploy the Edge Function from the repo, as `supabase functions deploy
 * api` does (the Management API bundles it). A failure prints the CLI
 * command.
 * @param {string} token @param {string} ref @param {string} root
 * @param {{ api: ReturnType<typeof createSupabaseApi>, log?: (line?: string) => void }} deps
 * @returns {Promise<boolean>}
 */
export async function deployApi(token, ref, root, { api, log = print }) {
  const verifyJwt = verifyJwtFromConfig(readFileSync(join(root, PATHS.configToml), "utf8"));
  const form = buildDeployForm(listFunctionFiles(root), { verifyJwt });
  const result = await task("Deploying the API", () => api.deployFunction(token, ref, form), {
    done: (deployed, elapsed) =>
      deployed.ok ? `API deployed (${elapsed}): ${projectUrl(ref)}/functions/v1/api` : null,
    log,
  });
  if (result.ok) return true;
  log(`  could not deploy the API: ${apiErrorMessage(result)}`);
  log(`  deploy it yourself: cd backend && supabase link --project-ref ${ref} && supabase functions deploy api`);
  return false;
}

/** What Supabase gives a new project: the link in an email would end on the developer's own machine. */
const DEFAULT_SITE_URL = "http://localhost:3000";

/**
 * The password reset email with the code (`{{ .Token }}`) the extension's
 * sign-in form takes. Supabase's default sends a link, which opens a web
 * page where nothing can finish the reset.
 */
export const RESET_EMAIL = {
  subject: "Your password reset code",
  content: [
    "<h2>Reset your password</h2>",
    "<p>Enter this code in the extension, with your new password:</p>",
    '<p style="font-size:24px;font-weight:bold;letter-spacing:4px">{{ .Token }}</p>',
    "<p>If you did not ask for a reset, ignore this email: your password stays as it is.</p>",
  ].join("\n"),
};

/**
 * Switch on the auth settings the extension needs: anonymous sign-ins (when
 * the extension runs anonymous-first), manual linking (so sign-in upgrades
 * the guest in place), email sign-in with a confirmed address, a page for
 * the confirmation link to end on (unless you set a Site URL), a password
 * reset email that carries a code (unless the template already has one, so
 * your own wording stays), and the extension's redirect URL on the
 * allowlist. With a Google client id and secret, Google sign-in too.
 *
 * "Confirm email" stays on: without it anyone can register someone else's
 * address, and Supabase later links that person's Google sign-in to the
 * same account.
 * @param {string} token @param {string} ref
 * @param {{
 *   api: ReturnType<typeof createSupabaseApi>,
 *   anonymous: boolean,
 *   redirect: string | null,
 *   google?: { clientId: string, secret: string } | null,
 *   log?: (line?: string) => void,
 * }} deps
 * @returns {Promise<{ ok: boolean, google: boolean | null, redirectAllowed: boolean | null, mailSender: boolean | null }>}
 */
export async function configureAuth(token, ref, { api, anonymous, redirect, google = null, log = print }) {
  const current = await task("Reading the auth settings", () => api.getAuthConfig(token, ref), { done: null, log });
  if (!current.ok) {
    log(`  could not read the auth settings: ${apiErrorMessage(current)}`);
    return { ok: false, google: null, redirectAllowed: null, mailSender: null };
  }
  const config = current.data ?? {};
  const mailSender = Boolean(config.smtp_host) || config.hook_send_email_enabled === true;
  const siteUrl = String(config.site_url ?? "").replace(/\/$/, "");
  /** @type {Record<string, unknown>} */
  const patch = {
    external_email_enabled: true,
    mailer_autoconfirm: false,
    security_manual_linking_enabled: true,
    ...(anonymous ? { external_anonymous_users_enabled: true } : {}),
    ...(siteUrl === "" || siteUrl === DEFAULT_SITE_URL ? { site_url: confirmedUrl(ref) } : {}),
    ...(redirect ? { uri_allow_list: mergeAllowList(config.uri_allow_list, redirect) } : {}),
    ...(google
      ? {
          external_google_enabled: true,
          external_google_client_id: google.clientId,
          external_google_secret: google.secret,
        }
      : {}),
  };
  const result = await task("Switching on the auth settings", () => api.patchAuthConfig(token, ref, patch), {
    done: null,
    log,
  });
  if (!result.ok) {
    log(`  could not update the auth settings: ${apiErrorMessage(result)}`);
    return {
      ok: false,
      google: config.external_google_enabled === true ? true : null,
      redirectAllowed: null,
      mailSender,
    };
  }
  const settled = result.data && typeof result.data === "object" ? result.data : { ...config, ...patch };

  // The reset email goes in a request of its own: a free project may change
  // its templates only once it has its own email service, and Supabase
  // refuses a whole request over one setting. An empty template is the
  // default, which sends a link.
  let resetByCode = String(config.mailer_templates_recovery_content ?? "").includes("{{ .Token }}");
  if (!resetByCode) {
    const reset = await api.patchAuthConfig(token, ref, {
      mailer_subjects_recovery: RESET_EMAIL.subject,
      mailer_templates_recovery_content: RESET_EMAIL.content,
    });
    resetByCode = reset.ok;
    if (!reset.ok && mailSender) log(`  could not set the password reset email: ${apiErrorMessage(reset)}`);
  }
  const on = [
    "email sign-in with a confirmed address",
    "manual linking",
    ...(resetByCode ? ["password reset by code"] : []),
    ...(anonymous ? ["anonymous sign-ins"] : []),
    ...(redirect ? ["the extension's redirect URL"] : []),
    ...(google ? ["Google sign-in"] : []),
  ];
  log(`  ${color.ok("✓")} Auth settings on: ${on.join(", ")}`);
  const allowed = String(settled.uri_allow_list ?? "")
    .split(",")
    .map((s) => s.trim());
  return {
    ok: true,
    google: settled.external_google_enabled === true,
    redirectAllowed: redirect === null || allowed.includes(redirect),
    mailSender,
  };
}

/**
 * Create a project in the organization `--supabase-org` names (else the
 * account's only one, or the one picked) and the region `--supabase-region`
 * names (else the one picked), named after the extension.
 * @param {string} token
 * @param {Array<{ slug: string, name: string }>} organizations
 * @param {{
 *   prompter: { ask: Function, select: Function } | null,
 *   args: { supabaseOrg?: string | null, supabaseRegion?: string | null },
 *   api: ReturnType<typeof createSupabaseApi>,
 *   log: (line?: string) => void,
 *   siteName: string | null,
 * }} deps
 * @returns {Promise<{ ref: string } | { reason: string }>}
 */
async function createProject(token, organizations, { prompter, args, api, log, siteName }) {
  const slugs = organizations.map((o) => o.slug);
  if (slugs.length === 0) {
    log(`This account has no organization yet. Create one at https://supabase.com/dashboard/new, then: ${RERUN}`);
    return { reason: "no-organization" };
  }
  let orgSlug = args.supabaseOrg ?? (slugs.length === 1 ? slugs[0] : null);
  if (orgSlug !== null && !slugs.includes(orgSlug)) {
    log(`No organization "${orgSlug}" on this account. Yours: ${slugs.join(", ")}`);
    return { reason: "bad-organization" };
  }
  if (orgSlug === null && !prompter) {
    log(`This account has several organizations (${slugs.join(", ")}); pass --supabase-org <slug>.`);
    return { reason: "ambiguous-organization" };
  }
  orgSlug ??= await prompter?.select(
    "\nOrganization",
    organizations.map((o) => ({ name: o.slug, hint: o.name })),
    slugs[0],
  );
  const region =
    args.supabaseRegion ??
    (prompter
      ? await prompter.select("\nRegion", REGIONS, DEFAULT_REGION, { note: "closest to your users" })
      : DEFAULT_REGION);
  const badRegion = validateRegion(region);
  if (badRegion) {
    log(badRegion);
    return { reason: "bad-region" };
  }
  let name = siteName ?? "My extension";
  if (prompter) name = await prompter.ask("Project name", name);
  const badName = validateProjectName(name);
  if (badName) {
    log(`  ${badName}`);
    return { reason: "bad-project-name" };
  }
  const project = { name: name.trim(), organizationSlug: orgSlug, region, dbPass: generateDbPassword() };
  const result = await task("Creating the Supabase project", () => api.createProject(token, project), {
    done: (answer) =>
      answer.ok && typeof answer.data?.ref === "string"
        ? `Supabase project ${answer.data.ref} created: ${dashboardUrl(answer.data.ref)}`
        : null,
    log,
  });
  if (result.ok && typeof result.data?.ref === "string") return { ref: result.data.ref };
  log(`  could not create the project: ${apiErrorMessage(result)}`);
  log(
    `  the free plan allows two active projects per organization; pause or delete one, or pick "existing". Then: ${RERUN}`,
  );
  return { reason: "create-failed" };
}

/**
 * The project the step sets up: `--supabase-project`, a new one
 * (`--supabase-create`, or asked), or one of the account's.
 * @param {string} token
 * @param {Array<{ slug: string, name: string }>} organizations
 * @param {Parameters<typeof createProject>[2] & { args: { supabaseProject?: string | null, supabaseCreate?: boolean } }} deps
 * @returns {Promise<{ ref: string, created?: boolean } | { reason: string }>}
 */
async function pickProject(token, organizations, deps) {
  const { prompter, args, api, log } = deps;
  if (args.supabaseProject != null) {
    const invalid = validateProjectRef(args.supabaseProject);
    if (!invalid) return { ref: args.supabaseProject };
    log(`Invalid --supabase-project ref: ${invalid}`);
    return { reason: "bad-project-ref" };
  }
  if (!prompter && !args.supabaseCreate) {
    log(
      "Headless Supabase setup needs --supabase-project <ref>, or --supabase-create (with --supabase-org <slug> when you have several organizations).",
    );
    return { reason: "no-project" };
  }
  const mode =
    args.supabaseCreate || !prompter
      ? "create"
      : await prompter.select(
          "\nSupabase project",
          [
            { name: "create", hint: "create a new project from here (free plan)" },
            { name: "existing", hint: "pick one of your existing projects" },
          ],
          "create",
        );
  if (mode === "create") {
    const created = await createProject(token, organizations, deps);
    return "ref" in created ? { ...created, created: true } : created;
  }
  const list = await task("Reading your projects", () => api.listProjects(token), { done: null, log });
  if (!list.ok) {
    log(`  could not list your projects (${apiErrorMessage(list)}). Check the network, then: ${RERUN}`);
    return { reason: "api-error" };
  }
  const projects = Array.isArray(list.data) ? list.data : [];
  if (projects.length === 0) {
    log('No Supabase projects on this account yet: re-run and choose "create".');
    return { reason: "no-projects" };
  }
  const ref = await prompter?.select(
    "\nWhich project?",
    projects.map((p) => ({
      name: p.ref,
      hint: `${p.name} · ${p.region}${p.status === "ACTIVE_HEALTHY" ? "" : ` · ${p.status}`}`,
    })),
    projects[0].ref,
  );
  return { ref };
}

/**
 * The Supabase step. Interactive with a prompter; headless with
 * `--supabase-project <ref>` (an existing project) or `--supabase-create`
 * (plus `--supabase-org <slug>` when the account has several
 * organizations, and optionally `--supabase-region <region>`).
 * @param {string} root repo root
 * @param {{
 *   prompter: { ask: Function, confirm: Function, select: Function, secret: Function } | null,
 *   args: { supabaseProject?: string | null, supabaseCreate?: boolean, supabaseOrg?: string | null, supabaseRegion?: string | null },
 *   log?: (line?: string) => void,
 *   api?: ReturnType<typeof createSupabaseApi>,
 *   env?: NodeJS.ProcessEnv,
 *   exec?: typeof run,
 *   sleep?: (ms: number) => Promise<void>,
 * }} deps
 * @returns {Promise<{ ok: boolean, ref?: string, reason?: string, token?: string }>}
 *   ok: the project is ready for the payments step. A failure after the
 *   project is known carries its ref (reason "schema-failed" or
 *   "deploy-failed": the auth settings and the checklist still ran).
 *   token: the access token the step used, handed in memory to the
 *   payments step of the same run so it is not asked for twice.
 */
export async function runSupabaseSetup(
  root,
  { prompter, args, log = print, api = createSupabaseApi(), env = process.env, exec = run, sleep = wait },
) {
  const { token, reason } = await accessToken({ prompter, log, rerun: RERUN, env, exec });
  if (token === null) return { ok: false, reason };

  const orgs = await task("Reading your Supabase account", () => api.listOrganizations(token), { done: null, log });
  if (!orgs.ok) {
    log(
      orgs.status === 401
        ? `Supabase rejected the access token (${apiErrorMessage(orgs)}). Run \`supabase login\` again or generate a new token at ${TOKENS_URL}, then: ${RERUN}`
        : `Could not reach the Supabase Management API (${apiErrorMessage(orgs)}). Check the network, then: ${RERUN}`,
    );
    return { ok: false, reason: orgs.status === 401 ? "bad-token" : "api-error" };
  }

  try {
    const siteName = readSiteField(root, "name");
    const organizations = Array.isArray(orgs.data) ? orgs.data : [];
    const picked = await pickProject(token, organizations, { prompter, args, api, log, siteName });
    if (!("ref" in picked)) return { ok: false, reason: picked.reason };
    const { ref, created = false } = picked;

    // The project must be up before keys, schema, and deploy.
    const state = await task(
      created ? "Waiting for the project to come up" : "Checking the project",
      () => waitForProject(token, ref, { api, sleep, attempts: created ? 60 : 3, intervalMs: created ? 5000 : 3000 }),
      { done: (up, elapsed) => (created && up === "ready" ? `Project is up (${elapsed})` : null), log },
    );
    if (state !== "ready") {
      log(
        state === "paused"
          ? `  project ${ref} is paused. Restore it in the dashboard (${dashboardUrl(ref)}), then: ${RERUN}`
          : state === "failed"
            ? `  project ${ref} failed to initialize; delete it in the dashboard and create a new one: ${RERUN}`
            : `  project ${ref} is still starting. Give it a minute, then: ${RERUN}`,
      );
      return { ok: false, reason: `project-${state}`, ref };
    }

    const keys = await task("Reading the project keys", () => api.apiKeys(token, ref), { done: null, log });
    const anonKey = keys.ok ? pickAnonKey(keys.data) : null;
    const existed = writeEnvFile(root, PATHS.env, { ...deriveEnvValues(ref), WXT_SUPABASE_ANON_KEY: anonKey });
    log(
      `  ${color.ok("✓")} ${PATHS.env} ${existed ? "updated" : "written"}: project URL, ${anonKey !== null ? "publishable key, " : ""}API URL`,
    );
    if (anonKey === null) {
      const why = keys.ok ? "none in the list" : apiErrorMessage(keys);
      log(`  the API did not return the publishable key (${why}); the checklist has where to copy it`);
    }

    // The API needs the schema, and the payments step needs the API. The
    // auth settings and the checklist run either way, and a failure is
    // reported at the end.
    const schema = await applySchema(token, ref, root, { api, log });
    const deployed = await deployApi(token, ref, root, { api, log });

    const anonymous = readEnv(readFileSync(join(root, PATHS.env), "utf8"), "WXT_ANONYMOUS_AUTH") === "true";
    const id = extensionId(root, log);
    const redirect = id !== null ? redirectUri(id) : null;
    let auth = await configureAuth(token, ref, { api, anonymous, redirect, log });

    const printChecklist = () => {
      log("");
      const { google, redirectAllowed, mailSender } = auth;
      const dashboard = { google, anonKeyInEnv: anonKey !== null, redirectAllowed, mailSender };
      for (const line of buildChecklist(ref, { extensionId: id ?? undefined, state: dashboard }, color)) log(line);
    };
    printChecklist();
    if (prompter && auth.google !== true) {
      const clientId = await askOauthClientId(prompter, RERUN, log);
      const secret = clientId === null ? "" : await prompter.secret("Client secret", "GOCSPX-… from the same page");
      if (clientId !== null && secret === "") log(`  no secret given; Google stays off (${RERUN} adds both)`);
      if (clientId !== null && secret !== "") {
        const allowed = auth.redirectAllowed;
        auth = await configureAuth(token, ref, { api, anonymous, redirect, google: { clientId, secret }, log });
        auth = { ...auth, redirectAllowed: auth.redirectAllowed ?? allowed };
        // The paste closes the checklist's own step: show what is left now.
        printChecklist();
      }
    }

    if (!schema.ok || !deployed) {
      const what = !schema.ok ? "its schema is not applied" : "its API is not deployed";
      log(`\nSupabase project ${ref} is configured, but ${what} (the reason is above). Fixed? Re-run: ${RERUN}`);
      return { ok: false, ref, reason: !schema.ok ? "schema-failed" : "deploy-failed" };
    }
    return { ok: true, ref, token };
  } catch (error) {
    log(`\nSupabase setup failed: ${error instanceof Error ? error.message : String(error)}`);
    log(`Fixed? Re-run: ${RERUN}`);
    return { ok: false, reason: "error" };
  }
}
