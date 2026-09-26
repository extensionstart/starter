/**
 * The payments step (`pnpm create extstart --payments-setup`, also offered
 * at the end of a wizard run), one flow on either backend stack: the
 * provider, its sandbox, its key, the settings stored where the stack's
 * API reads them, the products seeded (backend/payments/<provider>/
 * seed-products.mjs), the webhook registered (Stripe by API through
 * backend/payments/stripe/webhook.mjs; Polar and Paddle in their
 * dashboards, the secret pasted), then the stack's own finish.
 *
 * What differs is one small object per stack:
 *   - Firebase: waits for the Blaze plan first (an interactive run waits
 *     with the upgrade link and checks again), writes backend/functions/.env
 *     (return URLs, PAYMENT_PROVIDER, sandbox flag, card trial), keeps the
 *     key in Secret Manager, then deploys the API and runs the doctor.
 *   - Supabase: takes the project step's access token (or supabase
 *     login's, or a paste), stores the key and the settings as function
 *     secrets, records the provider in apps/extension/.env for the next
 *     run, then checks the API's /health. Nothing to deploy: the function
 *     reads its secrets on the next request.
 *
 * Keys stay in memory: they go to Secret Manager over stdin, to the
 * Management API as a request body, and to the seed as an environment
 * variable, never into a log line.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

import { apiErrorMessage, request, retry, wait, writeEnvFile } from "./cloud.js";
import { hasEnv, readEnv, setEnv, unsetEnv } from "./env-file.js";
import { blazeUrl, createFirebaseCli, createGoogleApi, mintAccessToken } from "./firebase-setup.js";
import { discoverModules } from "./modules.js";
import { DOCS } from "./next-steps.js";
import { isVerbose, print, printCaptured, task } from "./output.js";
import { color } from "./prompts.js";
import { run, runCaptured } from "./run.js";
import { accessToken, createSupabaseApi, projectUrl, refFromEnv, RERUN as SUPABASE_RERUN } from "./supabase-setup.js";

export const PAYMENT_PROVIDERS = ["stripe", "polar", "paddle"];

/**
 * The module each provider but Stripe ships as. Stripe always ships; the
 * wizard keeps the module of the provider the buyer picks and removes the
 * others, adapter, seed and all.
 * @type {Record<string, string>}
 */
export const PROVIDER_MODULES = { polar: "payments-polar", paddle: "payments-paddle" };

/**
 * What each provider's setup needs. keyPattern's first group is the key's
 * prefix, which the masked echo keeps.
 */
export const PROVIDER_SPECS = {
  stripe: {
    label: "Stripe",
    secret: "STRIPE_SECRET_KEY",
    keyLabel: "Stripe secret key",
    keyHint: "sk_test_… from https://dashboard.stripe.com/test/apikeys",
    keyPattern: /^(sk_(?:test|live)_)[A-Za-z0-9]{8,}$/,
    webhookSecret: "STRIPE_WEBHOOK_SECRET",
    webhookWhere: null,
    sandboxVar: null,
  },
  polar: {
    label: "Polar",
    secret: "POLAR_ACCESS_TOKEN",
    keyLabel: "Polar organization access token",
    keyHint: "polar_oat_… from Settings → Organization Access Tokens",
    keyPattern: /^(polar_[a-z]+_)[A-Za-z0-9_-]{8,}$/,
    webhookSecret: "POLAR_WEBHOOK_SECRET",
    webhookWhere: "Dashboard → Settings → Webhooks → add the URL below, format Raw",
    sandboxVar: "POLAR_SANDBOX",
  },
  paddle: {
    label: "Paddle",
    secret: "PADDLE_API_KEY",
    keyLabel: "Paddle API key",
    keyHint: "pdl_…_apikey_… from Developer tools → Authentication",
    keyPattern: /^(pdl_[a-z]+_apikey_)[A-Za-z0-9_]{8,}$/,
    webhookSecret: "PADDLE_WEBHOOK_SECRET",
    webhookWhere: "Developer tools → Notifications → add a destination with the URL below",
    sandboxVar: "PADDLE_SANDBOX",
  },
};

export const RERUN = "pnpm create extstart --payments-setup";

/** @param {string} path */
const readIf = (path) => (existsSync(path) ? readFileSync(path, "utf8") : null);

/* ================= pure ================= */

/**
 * The provider a clone records: the active PAYMENT_PROVIDER line of the
 * stack's .env, else of its .env.example (the wizard writes the answer
 * there), else stripe.
 * @param {string | null} envSource
 * @param {string | null} exampleSource
 */
export function resolveProvider(envSource, exampleSource) {
  for (const source of [envSource, exampleSource]) {
    const found = source === null ? null : readEnv(source, "PAYMENT_PROVIDER");
    if (found) return found;
  }
  return "stripe";
}

/**
 * The providers a clone ships: Stripe, and each other one whose module
 * the clone still has.
 * @param {string[]} moduleIds the ids of the clone's module.json manifests
 */
export function shippedProviders(moduleIds) {
  return PAYMENT_PROVIDERS.filter((name) => name === "stripe" || moduleIds.includes(PROVIDER_MODULES[name] ?? ""));
}

/**
 * What to say when a provider the clone no longer ships is asked for.
 * @param {string} provider
 * @param {string[]} shipped what shippedProviders returns
 */
export function providerRemoved(provider, shipped) {
  const label = PROVIDER_SPECS[/** @type {keyof typeof PROVIDER_SPECS} */ (provider)]?.label ?? provider;
  return (
    `${label} is not in this clone: an earlier wizard run removed it (the clone ships ${shipped.join(" and ")}). ` +
    `To switch to ${label}, copy its files back from the kit first: ${DOCS}/guides/billing/#switch-providers`
  );
}

/**
 * The provider the clone is set to. The Firebase function reads
 * backend/functions/.env at deploy; a Supabase clone keeps the choice in
 * the extension env next to its project URL (the function reads a secret,
 * which cannot be read back). Never bundled either way: only WXT_
 * variables reach the extension.
 * @param {string} root repo root
 * @param {"firebase" | "supabase"} stack
 */
export function currentProvider(root, stack) {
  const dir = join(root, stack === "supabase" ? "apps/extension" : "backend/functions");
  return resolveProvider(readIf(join(dir, ".env")), readIf(join(dir, ".env.example")));
}

/**
 * Which stack the clone runs on: `supabase` when apps/extension/.env (or,
 * failing that, its template) says WXT_BACKEND=supabase, else `firebase`.
 * @param {string | null} envSource
 * @param {string | null} exampleSource
 * @returns {"firebase" | "supabase"}
 */
export function resolveStack(envSource, exampleSource) {
  for (const source of [envSource, exampleSource]) {
    const backend = source === null ? null : readEnv(source, "WXT_BACKEND");
    if (backend) return backend === "supabase" ? "supabase" : "firebase";
  }
  return "firebase";
}

/**
 * The project id from backend/functions/.firebaserc, or null when it is
 * missing, unreadable, or still the checked-in placeholder.
 * @param {string | null} source
 */
export function readProjectId(source) {
  if (source === null) return null;
  try {
    const id = JSON.parse(source)?.projects?.default;
    return typeof id === "string" && id !== "" && !id.startsWith("your-") ? id : null;
  } catch {
    return null;
  }
}

/**
 * Format gate for a pasted key: catches a copied label, a truncated paste,
 * or a key of the wrong provider before it goes anywhere.
 * @param {string} provider
 * @param {string} key
 * @returns {string | null} error message, null when it looks right
 */
export function validateProviderKey(provider, key) {
  const spec = PROVIDER_SPECS[/** @type {keyof typeof PROVIDER_SPECS} */ (provider)];
  if (!spec) return `Unknown provider "${provider}".`;
  if (/\s/.test(key)) return "The key contains whitespace; paste only the key.";
  if (!spec.keyPattern.test(key)) return `That does not look like a ${spec.label} key (${spec.keyHint}).`;
  return null;
}

const PLACEHOLDER_URL = /<your-project|example\.com/;

/**
 * backend/functions/.env for a real project: return URLs on the project's
 * Hosting origin wherever a placeholder still stands (custom values stay),
 * the provider line active, the sandbox flag for providers that have one,
 * the card-trial length paywall.config.ts asks for (what Stripe enforces;
 * the other providers ignore it), and BILLING_DISABLED commented out
 * (billing is being switched on).
 * @param {string} source .env or .env.example content
 * @param {{ projectId: string, provider: string, sandbox?: boolean, trialDays?: number }} values
 */
export function fillBackendEnv(source, { projectId, provider, sandbox = false, trialDays = 0 }) {
  const spec = PROVIDER_SPECS[/** @type {keyof typeof PROVIDER_SPECS} */ (provider)];
  const origin = `https://${projectId}.firebaseapp.com`;
  /** @type {Record<string, string>} */
  const values = {};
  for (const [name, page] of [
    ["BILLING_SUCCESS_URL", "success"],
    ["BILLING_CANCEL_URL", "cancel"],
    ["BILLING_PORTAL_RETURN_URL", "portal"],
  ]) {
    const current = readEnv(source, name);
    if (current === null || current === "" || PLACEHOLDER_URL.test(current)) values[name] = `${origin}/${page}`;
  }
  values.PAYMENT_PROVIDER = provider;
  values.BILLING_TRIAL_DAYS = String(trialDays);
  // A provider's sandbox slot follows the answer; production adds no line.
  if (spec?.sandboxVar && (sandbox || hasEnv(source, spec.sandboxVar))) values[spec.sandboxVar] = String(sandbox);
  return unsetEnv(setEnv(source, values), ["BILLING_DISABLED"]);
}

/** @param {string} projectId */
export const webhookUrl = (projectId) => `https://us-central1-${projectId}.cloudfunctions.net/api/billing/webhook`;

/** The Edge Function's base URL. @param {string} ref */
const supabaseApiUrl = (ref) => `${projectUrl(ref)}/functions/v1/api`;

/**
 * The card-trial length checkout offers, read from paywall.config.ts:
 * `trial: { days: N, card: true }` → N; a no-card trial or no trial → 0.
 * @param {string | null} source apps/extension/paywall.config.ts content
 */
export function trialDaysFromPaywallConfig(source) {
  if (source === null) return 0;
  // Comments go first, so an example in a doc comment never counts (the doctor reads it the same way).
  const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
  const block = /\btrial\s*:\s*\{([^}]*)\}/.exec(code)?.[1];
  if (block === undefined || !/\bcard\s*:\s*true\b/.test(block)) return 0;
  const days = /\bdays\s*:\s*(\d+)/.exec(block)?.[1];
  return days === undefined ? 0 : Number(days);
}

/**
 * The provider's settings as function secrets (the Supabase stack): the
 * key, the provider switch, its sandbox flag, and the card-trial length
 * (every provider's checkout offers a trial only while it is above 0).
 * @param {string} provider
 * @param {string} key
 * @param {{ sandbox?: boolean, trialDays?: number }} [opts]
 * @returns {Array<{ name: string, value: string }>}
 */
export function supabaseSecrets(provider, key, { sandbox = false, trialDays = 0 } = {}) {
  const spec = PROVIDER_SPECS[/** @type {keyof typeof PROVIDER_SPECS} */ (provider)];
  return [
    { name: spec.secret, value: key },
    { name: "PAYMENT_PROVIDER", value: provider },
    ...(spec.sandboxVar ? [{ name: spec.sandboxVar, value: String(sandbox) }] : []),
    { name: "BILLING_TRIAL_DAYS", value: String(trialDays) },
  ];
}

/* ================= the commands the step runs ================= */

/**
 * Every command keeps its output until it fails (--verbose streams it),
 * and is async, so the step's spinner keeps moving.
 * @param {typeof runCaptured} [exec]
 */
function createRunner(exec = runCaptured) {
  return {
    /**
     * `firebase functions:secrets:set NAME --data-file -` with the value on
     * stdin, so it never appears in a process list or a log.
     * @param {string} name @param {string} value @param {string} projectId @param {string} cwd
     */
    async secretSet(name, value, projectId, cwd) {
      await exec(
        "firebase",
        ["functions:secrets:set", name, "--data-file", "-", "--project", projectId, "--force", "--non-interactive"],
        { cwd, input: value },
      );
    },
    /** A backend/functions package script. @param {string} name @param {string} cwd */
    async script(name, cwd) {
      await exec("pnpm", ["--silent", "run", name], { cwd, inherit: isVerbose() });
    },
    /** `firebase:deploy` without Hosting, which the Firebase step of the same run deployed. @param {string} cwd */
    async deployApi(cwd) {
      await exec("firebase", ["deploy", "--only", "functions,firestore:rules", "--force"], {
        cwd,
        inherit: isVerbose(),
      });
    },
    /** A Node script. @param {string} script absolute path @param {string} cwd @param {Record<string, string>} [env] */
    async node(script, cwd, env = {}) {
      await exec(process.execPath, [script], { cwd, env: { ...process.env, ...env }, inherit: isVerbose() });
    },
  };
}

/** @typedef {ReturnType<typeof createRunner>} Runner */

/**
 * Pauses while Secret Manager switches on (about 2 minutes in all). A
 * project's first `secrets:set` enables the API itself, and the write
 * right after can be refused until the change reaches Google's servers.
 */
const SECRET_MANAGER_WAITS = [5000, 10000, 15000, 20000, 30000, 40000];

/**
 * True for a refusal that only means Secret Manager is still switching on
 * ("has not been used in project … or it is disabled", "wait a few minutes
 * for the action to propagate"). Anything else fails at once.
 * @param {unknown} error
 */
export function isSecretManagerWarmingUp(error) {
  const seen = /** @type {{ output?: unknown, stdout?: unknown, stderr?: unknown, message?: unknown }} */ (error ?? {});
  const said = [seen.output, seen.stdout, seen.stderr, seen.message].filter((s) => typeof s === "string").join("\n");
  return /has not been used in project|it is disabled|SERVICE_DISABLED|to propagate/i.test(said);
}

/**
 * @typedef {{
 *   webhookUrl: string,
 *   ready: () => Promise<string | null>,
 *   storeSettings: (s: { provider: string, key: string, sandbox: boolean, trialDays: number }) => Promise<string>,
 *   storeSecret: (name: string, value: string) => Promise<void>,
 *   storeByHand: (name: string) => string,
 *   finish: () => Promise<{ ok: boolean, doctor?: boolean, reason?: string }>,
 * }} Stack
 *   ready: null when the stack can take payments now, else the reason it
 *     cannot (said so, with the rerun).
 *   storeSettings: stores the key and the settings, and says what, for the
 *     ✓ line; throws with the reason.
 *   storeByHand: the command that stores a secret the step could not.
 *   finish: deploy and doctor, or the API check.
 */

/**
 * The Firebase stack, or the reason it cannot run (said so).
 * @param {string} root
 * @param {{ prompter: any, log: (line?: string) => void, cli: ReturnType<typeof createFirebaseCli>, api: ReturnType<typeof createGoogleApi>, runner: Runner, hostingDeployed: boolean, sleep: (ms: number) => Promise<void> }} deps
 * @returns {Stack | { reason: string }}
 */
function firebaseStack(root, { prompter, log, cli, api, runner, hostingDeployed, sleep }) {
  const dir = join(root, "backend/functions");
  if (!existsSync(join(dir, "package.json"))) {
    log("This clone has no backend/functions: the Firebase backend was dropped, so there is nothing to deploy.");
    return { reason: "no-backend" };
  }
  const projectId = readProjectId(readIf(join(dir, ".firebaserc")));
  if (projectId === null) {
    log("The backend has no Firebase project yet. Run the Firebase step first: pnpm create extstart --firebase");
    return { reason: "no-project" };
  }
  /** A secret, retried quietly while Secret Manager switches on for a new project. @param {string} name @param {string} value */
  const storeSecret = async (name, value) => {
    /** @returns {Promise<unknown>} null once stored, else what the CLI threw */
    const attempt = async () => {
      try {
        await runner.secretSet(name, value, projectId, dir);
        return null;
      } catch (error) {
        return error;
      }
    };
    const error = await retry(attempt, {
      done: (result) => result === null || !isSecretManagerWarmingUp(result),
      waits: SECRET_MANAGER_WAITS,
      sleep,
    });
    if (error !== null) throw error;
  };
  // A fresh token each time: the wait for Blaze can outlast one.
  const blaze = async () => {
    const token = await mintAccessToken(cli, api);
    return token === null ? null : api.billingEnabled(projectId, token);
  };
  return {
    webhookUrl: webhookUrl(projectId),
    // Cloud Functions cannot deploy without Blaze, and the upgrade happens
    // only in the console: an interactive run waits there and checks again.
    async ready() {
      let on = await blaze();
      if (on !== false) return null;
      log("  the project is not on the Blaze plan yet, and Cloud Functions cannot deploy without it:");
      log(`    ${blazeUrl(projectId)}`);
      if (!prompter) {
        log(`    then: ${RERUN}`);
        return "no-blaze";
      }
      log("  Upgrade there (the free quota covers development), then come back here.");
      while (on === false) {
        if (!(await prompter.confirm("Upgraded to Blaze? Yes checks again; No keeps payments for later", true))) {
          log(`  kept for later: ${RERUN}`);
          return "no-blaze";
        }
        on = await blaze();
        if (on === false) log("  still not on Blaze; the console can take a moment to show the upgrade");
      }
      log(
        on === true
          ? `  ${color.ok("✓")} Blaze plan: on`
          : "  could not read the plan (the Firebase login may have expired: firebase login --reauth); going on, and the deploy says if Blaze is still off",
      );
      return null;
    },
    async storeSettings({ provider, key, sandbox, trialDays }) {
      writeEnvFile(root, "backend/functions/.env", (source) =>
        fillBackendEnv(source, { projectId, provider, sandbox, trialDays }),
      );
      const spec = PROVIDER_SPECS[/** @type {keyof typeof PROVIDER_SPECS} */ (provider)];
      await storeSecret(spec.secret, key);
      const trial = trialDays === 0 ? "none" : `${trialDays} days`;
      return `${spec.secret} stored in Secret Manager; backend/functions/.env set (card trial: ${trial})`;
    },
    storeSecret,
    storeByHand: (name) => `from backend/functions: firebase functions:secrets:set ${name}, then pnpm firebase:deploy`,
    async finish() {
      try {
        await task(
          hostingDeployed ? "Deploying the API" : "Deploying the API and the website",
          () => (hostingDeployed ? runner.deployApi(dir) : runner.script("firebase:deploy", dir)),
          {
            done: (_, elapsed) => `${hostingDeployed ? "API" : "API and website"} deployed (${elapsed})`,
            failed: "The deploy failed:",
            log,
          },
        );
      } catch (error) {
        printCaptured(error, log);
        log("  fix what it says, then from backend/functions: pnpm firebase:deploy, pnpm run doctor");
        return { ok: false, reason: "deploy-failed" };
      }
      try {
        await task("Running the doctor", () => runner.script("doctor", dir), {
          done: "Doctor: billing chain is live",
          failed: "Doctor found something red:",
          log,
        });
        return { ok: true, doctor: true };
      } catch (error) {
        printCaptured(error, log);
        log("  its report names the fix; re-check with pnpm run doctor from backend/functions.");
        return { ok: true, doctor: false };
      }
    },
  };
}

/**
 * The Supabase stack, or the reason it cannot run (said so).
 * @param {string} root
 * @param {{ prompter: any, log: (line?: string) => void, supabaseApi: ReturnType<typeof createSupabaseApi>, supabaseToken: string | null, env: NodeJS.ProcessEnv, exec: typeof run, fetchImpl: typeof fetch }} deps
 * @returns {Stack | { reason: string }}
 */
function supabaseStack(root, { prompter, log, supabaseApi, supabaseToken, env, exec, fetchImpl }) {
  const ref = refFromEnv(readIf(join(root, "apps/extension/.env")));
  if (ref === null) {
    log(`The extension has no Supabase project yet. Run the project step first: ${SUPABASE_RERUN}`);
    return { reason: "no-project" };
  }
  const url = supabaseApiUrl(ref);
  let token = "";
  /** @param {Array<{ name: string, value: string }>} secrets */
  const store = async (secrets) => {
    const answer = await supabaseApi.setSecrets(token, ref, secrets);
    if (!answer.ok) throw new Error(apiErrorMessage(answer));
  };
  return {
    webhookUrl: `${url}/billing/webhook`,
    async ready() {
      const found = await accessToken({ prompter, log, rerun: RERUN, env, exec, given: supabaseToken });
      if (found.token === null) return found.reason;
      token = found.token;
      return null;
    },
    async storeSettings({ provider, key, sandbox, trialDays }) {
      const secrets = supabaseSecrets(provider, key, { sandbox, trialDays });
      await store(secrets);
      // Recorded where the next run reads it, as backend/functions/.env does on Firebase.
      writeEnvFile(root, "apps/extension/.env", { PAYMENT_PROVIDER: provider });
      return `${secrets.map((s) => s.name).join(", ")} stored as function secrets`;
    },
    storeSecret: (name, value) => store([{ name, value }]),
    storeByHand: (name) => `cd backend && supabase secrets set ${name}=…`,
    // Secrets apply to the next request: nothing to deploy, only a check that the API answers.
    async finish() {
      const healthy = await task(
        "Checking the API",
        async () => {
          const { ok, data } = await request(`${url}/health`, { fetchImpl });
          return ok && data?.ok === true;
        },
        { done: (answers) => (answers ? `${url} answers; checkout returns to its own /return pages` : null), log },
      );
      if (!healthy) {
        log(
          `  the API did not answer at ${url}/health; deploy it: ${SUPABASE_RERUN} (or cd backend && supabase functions deploy api)`,
        );
      }
      return { ok: true, doctor: healthy };
    },
  };
}

/* ================= the step ================= */

/**
 * The provider key: from the environment, else asked without echo. Returns
 * null when none was given, false when it fails the format gate (either
 * said so), else the key, confirmed with a masked echo.
 * @param {keyof typeof PROVIDER_SPECS} provider
 * @param {{ prompter: any, env: NodeJS.ProcessEnv, log: (line: string) => void }} deps
 */
async function askProviderKey(provider, { prompter, env, log }) {
  const spec = PROVIDER_SPECS[provider];
  const fromEnv = typeof env[spec.secret] === "string" && env[spec.secret] !== "";
  const key = fromEnv
    ? String(env[spec.secret])
    : prompter
      ? await prompter.secret(`\n${spec.keyLabel}`, spec.keyHint)
      : "";
  if (!key) {
    log(
      `  no ${spec.keyLabel.toLowerCase()} given. Paste it when asked, or export ${spec.secret} for a headless run, then: ${RERUN}`,
    );
    return null;
  }
  const invalid = validateProviderKey(provider, key);
  if (invalid) {
    log(`  ${invalid}`);
    log(`  then: ${RERUN}`);
    return false;
  }
  // Enough of the key to recognize it: its prefix and last four.
  const masked = `${spec.keyPattern.exec(key)?.[1] ?? ""}…${key.slice(-4)}`;
  log(`  ${color.ok("✓")} ${spec.keyLabel} ${fromEnv ? `read from $${spec.secret}` : "received"} (${masked})`);
  return key;
}

/**
 * Register the webhook: Stripe's by API, its signing secret stored; Polar's
 * and Paddle's in their dashboards, the secret pasted. False when Stripe
 * refused (said so).
 * @param {string} root
 * @param {keyof typeof PROVIDER_SPECS} provider
 * @param {string} key
 * @param {Stack} stack
 * @param {{ prompter: any, log: (line?: string) => void, webhooks: { createWebhookEndpoint: Function } | null }} deps
 */
async function registerWebhook(root, provider, key, stack, { prompter, log, webhooks }) {
  const spec = PROVIDER_SPECS[provider];
  const url = stack.webhookUrl;
  /** @param {string} value */
  const storeSecret = async (value) => {
    try {
      await stack.storeSecret(spec.webhookSecret, value);
      return true;
    } catch (error) {
      log(`  could not store ${spec.webhookSecret}: ${failReason(error)}`);
      log(`  store it yourself: ${stack.storeByHand(spec.webhookSecret)}`);
      return false;
    }
  };
  if (spec.webhookWhere !== null) {
    log(`The ${spec.label} webhook is created in the dashboard (${spec.webhookWhere}):`);
    log(`    ${url}`);
    const pasted = prompter ? await prompter.secret("Paste the webhook secret (Enter to skip)", "") : "";
    if (!pasted) log(`  skipped; store it later: ${stack.storeByHand(spec.webhookSecret)}`);
    else if (await storeSecret(pasted)) log(`  ${color.ok("✓")} ${spec.webhookSecret} stored`);
    return true;
  }
  let result;
  try {
    const stripe = webhooks ?? (await import(pathToFileURL(join(root, "backend/payments/stripe/webhook.mjs")).href));
    result = await task("Registering the webhook", () => stripe.createWebhookEndpoint({ secretKey: key, url }), {
      done: null,
      failed: null,
      log,
    });
  } catch (error) {
    log(`  could not register the webhook: ${firstLine(error)}`);
    log(`  then: ${RERUN}`);
    return false;
  }
  if (result.status !== "created") {
    log(
      `  webhook already registered for ${url}; nothing to do (to rotate its secret: delete it in the Stripe dashboard and rerun)`,
    );
  } else if (await storeSecret(result.secret)) {
    log(`  ${color.ok("✓")} webhook ${result.id} created for ${url}; ${spec.webhookSecret} stored`);
  } else {
    log("  for a fresh secret, delete the endpoint in the Stripe dashboard and rerun");
  }
  return true;
}

/**
 * Run the payments step on the clone's stack.
 * @param {string} root repo root
 * @param {{
 *   prompter: { ask: Function, confirm: Function, select: Function, secret: Function } | null,
 *   args: { payments?: string | null },
 *   log?: (line?: string) => void,
 *   cli?: ReturnType<typeof createFirebaseCli>,
 *   api?: ReturnType<typeof createGoogleApi>,
 *   runner?: Runner,
 *   env?: NodeJS.ProcessEnv,
 *   supabaseToken?: string | null,
 *   supabaseApi?: ReturnType<typeof createSupabaseApi>,
 *   webhooks?: { createWebhookEndpoint: Function } | null,
 *   fetchImpl?: typeof fetch,
 *   exec?: typeof run,
 *   hostingDeployed?: boolean,
 *   sleep?: (ms: number) => Promise<void>,
 * }} deps hostingDeployed: the Firebase step of this run deployed the
 *   website and the hosted pages, so the API deploy leaves Hosting out
 * @returns {Promise<{ ok: boolean, provider?: string, reason?: string, doctor?: boolean }>}
 */
export async function runPaymentsSetup(
  root,
  {
    prompter,
    args,
    log = print,
    cli = createFirebaseCli(),
    api = createGoogleApi(),
    runner = createRunner(),
    env = process.env,
    supabaseToken = null,
    supabaseApi = createSupabaseApi(),
    webhooks = null,
    fetchImpl = fetch,
    exec = run,
    hostingDeployed = false,
    sleep = wait,
  },
) {
  if (!existsSync(join(root, "packages/core-billing"))) {
    log("This clone has no billing module (the wizard dropped it): nothing to set up.");
    return { ok: false, reason: "no-billing" };
  }
  const kind = resolveStack(
    readIf(join(root, "apps/extension/.env")),
    readIf(join(root, "apps/extension/.env.example")),
  );
  const stack =
    kind === "supabase"
      ? supabaseStack(root, { prompter, log, supabaseApi, supabaseToken, env, exec, fetchImpl })
      : firebaseStack(root, { prompter, log, cli, api, runner, hostingDeployed, sleep });
  if ("reason" in stack) return { ok: false, reason: stack.reason };

  // The wizard passes its answer; a standalone run asks, the recorded one
  // first, among the providers the clone ships.
  const shipped = shippedProviders(discoverModules(root).map((m) => m.id));
  const recorded = currentProvider(root, kind);
  let provider = args.payments ?? recorded;
  if (!args.payments && prompter) {
    provider =
      shipped.length > 1
        ? await prompter.select(
            "\nPayment provider",
            shipped.map((name) => ({ name })),
            shipped.includes(recorded) ? recorded : "stripe",
          )
        : "stripe";
  }
  if (!PAYMENT_PROVIDERS.includes(provider)) {
    throw new Error(`Unknown --payments "${provider}". Valid: ${PAYMENT_PROVIDERS.join(", ")}`);
  }
  if (!shipped.includes(provider)) {
    log(providerRemoved(provider, shipped));
    return { ok: false, reason: "provider-removed" };
  }
  const id = /** @type {keyof typeof PROVIDER_SPECS} */ (provider);
  const spec = PROVIDER_SPECS[id];

  const notReady = await stack.ready();
  if (notReady !== null) return { ok: false, reason: notReady };
  let sandbox = false;
  if (spec.sandboxVar) {
    sandbox = prompter ? await prompter.confirm(`Use the ${spec.label} sandbox (test environment)?`, true) : true;
  }
  const key = await askProviderKey(id, { prompter, env, log });
  if (key === null) return { ok: false, reason: "no-key" };
  if (key === false) return { ok: false, reason: "bad-key" };
  // The server enforces the card trial, so its length follows the config.
  const trialDays = trialDaysFromPaywallConfig(readIf(join(root, "apps/extension/paywall.config.ts")));

  try {
    await task("Storing the key and the settings", () => stack.storeSettings({ provider, key, sandbox, trialDays }), {
      done: (stored) => stored,
      failed: null,
      log,
    });
  } catch (error) {
    log(`  could not store the key: ${failReason(error)}`);
    log(`  then: ${RERUN}`);
    return { ok: false, reason: "secret-failed" };
  }

  // Polar and Paddle keep the trial on the product, so the seed gets the
  // card trial and the sandbox flag with the key.
  const seedEnv = {
    [spec.secret]: key,
    BILLING_TRIAL_DAYS: String(trialDays),
    ...(spec.sandboxVar ? { [spec.sandboxVar]: String(sandbox) } : {}),
  };
  try {
    const seed = join(root, "backend/payments", provider, "seed-products.mjs");
    await task("Creating the products", () => runner.node(seed, root, seedEnv), {
      done: `Products created in ${spec.label}`,
      failed: "The seed failed:",
      log,
    });
  } catch (error) {
    printCaptured(error, log);
    log(`  fix what it says, then: ${RERUN}`);
    return { ok: false, reason: "seed-failed" };
  }

  if (!(await registerWebhook(root, id, key, stack, { prompter, log, webhooks }))) {
    return { ok: false, reason: "webhook-failed" };
  }
  const finished = await stack.finish();
  return finished.ok ? { ok: true, provider, doctor: finished.doctor } : { ok: false, reason: finished.reason };
}

/** @param {unknown} error */
const firstLine = (error) => (error instanceof Error ? error.message : String(error)).split("\n")[0];

/**
 * Why a command failed: the last thing it said, else the error's first
 * line. Both streams count: the Firebase CLI prints its reason on stdout.
 * @param {unknown} error
 */
const failReason = (error) => {
  const seen = /** @type {{ output?: unknown, stderr?: unknown }} */ (error);
  const text = typeof seen?.output === "string" && seen.output.trim() ? seen.output : seen?.stderr;
  const said = typeof text === "string" ? text.trim().split("\n").filter(Boolean).at(-1) : undefined;
  return said ?? firstLine(error);
};
