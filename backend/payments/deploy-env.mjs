/**
 * What the provider scripts share: the deploy's settings and secrets, and
 * one way to stop. The environment's values come first.
 */
// module:backend-firebase:start
// On the Firebase stack the settings also live in backend/functions/.env,
// which `firebase deploy` reads and a plain `node` script does not, so the
// seeds load it here, and a secret the environment does not hold comes from
// the project's Secret Manager.
import { execSync } from "node:child_process";
// module:backend-firebase:end
import { existsSync } from "node:fs";
import process from "node:process";

const FUNCTIONS_ENV = new URL("../functions/.env", import.meta.url);
const PROJECT_GUARD = new URL("../functions/scripts/check-project.mjs", import.meta.url); // module:backend-firebase

/** Print the reason and exit 1. */
export function fail(message) {
  console.error(`✗ ${message}`);
  process.exit(1);
}

/** Loads backend/functions/.env when present. A variable the environment already sets wins. */
export function loadDeployEnv() {
  if (existsSync(FUNCTIONS_ENV)) process.loadEnvFile(FUNCTIONS_ENV);
}

/**
 * BILLING_TRIAL_DAYS, read the way the backend reads it
 * (src/billing/provider.ts): unset or blank is 0 (no trial), a whole number
 * is that many days, and anything else is null, a value to fix.
 * @param {string | undefined} value
 * @returns {number | null}
 */
export function parseTrialDays(value) {
  const days = value?.trim() ?? "";
  if (days === "") return 0;
  return /^\d+$/.test(days) ? Number(days) : null;
}

/**
 * The trial the seeds put on the recurring plans, in days: BILLING_TRIAL_DAYS,
 * which must equal the `days` of a `trial: { days, card: true }` in
 * apps/extension/paywall.config.ts, so a plan never carries a trial the
 * paywall does not offer.
 */
export function trialDays() {
  const days = parseTrialDays(process.env.BILLING_TRIAL_DAYS);
  if (days === null) fail(`BILLING_TRIAL_DAYS=${process.env.BILLING_TRIAL_DAYS} is not a whole number of days`);
  return days;
}

// module:backend-firebase:start
/*
 * The Firebase CLI runs through a shell (execSync): on Windows npm installs
 * it as `firebase.cmd`, which cannot be started directly.
 */

/**
 * A secret from the selected Firebase project's Secret Manager, or null
 * when it has none (or the Firebase CLI cannot reach it).
 * @param {string} name
 * @returns {string | null}
 */
export function firebaseSecret(name) {
  try {
    return execSync(`firebase functions:secrets:access ${name}`, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return null;
  }
}

/**
 * Stores a secret there. The value goes in through stdin, so it never
 * appears in a process list.
 * @param {string} name
 * @param {string} value
 */
export function setFirebaseSecret(name, value) {
  execSync(`firebase functions:secrets:set ${name} --data-file -`, {
    input: value,
    stdio: ["pipe", "ignore", "inherit"],
  });
}
// module:backend-firebase:end

/**
 * A provider secret: the environment's value when set (the setup wizard
 * passes it that way), else the stack's secret store.
 * @param {string} name e.g. STRIPE_SECRET_KEY
 */
export async function providerSecret(name) {
  const fromEnv = process.env[name];
  if (fromEnv !== undefined && fromEnv !== "") return fromEnv;
  // module:backend-firebase:start
  // The Firebase project's Secret Manager, once the guard has checked the
  // project is yours (never the checked-in placeholder).
  if (existsSync(PROJECT_GUARD)) {
    const { assertOwnProject } = await import(PROJECT_GUARD.href);
    assertOwnProject();
    return (
      firebaseSecret(name) ??
      fail(`${name} is not set: export it in the environment, or run \`firebase functions:secrets:set ${name}\` first.`)
    );
  }
  // module:backend-firebase:end
  return fail(`${name} is not set: export it in the environment first.`);
}
