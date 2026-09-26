/**
 * The doctor's decisions as pure functions over file contents and env
 * values, so they are unit-tested (test/doctor-checks.test.ts) without a
 * project, a deploy, or the network. scripts/doctor.mjs does the I/O and
 * the printing.
 */
import { parseTrialDays } from "../../payments/deploy-env.mjs";

/**
 * Days of the trial apps/extension/paywall.config.ts offers at checkout:
 * the `days` of `trial: { days, card: true }`. A no-card trial (it runs on
 * the device from install) and `trial: false` are 0. Comments are dropped
 * first, so an example in a doc comment never counts.
 * @param {string} source
 */
export function cardTrialDays(source) {
  const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
  const block = /\btrial\s*:\s*\{([^}]*)\}/.exec(code)?.[1];
  if (block === undefined || !/\bcard\s*:\s*true\b/.test(block)) return 0;
  const days = /\bdays\s*:\s*(\d+)/.exec(block)?.[1];
  return days === undefined ? 0 : Number(days);
}

/**
 * BILLING_TRIAL_DAYS against the paywall: checkout starts the trial for
 * every eligible buyer (Stripe per session; a provider that keeps trials on
 * the product, through the products its seed creates), so it must be
 * exactly the trial the paywall offers, or 0 when it offers none.
 * @param {Record<string, string | undefined>} env backend/functions/.env
 * @param {string} paywallSource apps/extension/paywall.config.ts
 * @param {string} provider
 * @returns {{ ok: true, message: string } | { ok: false, message: string, hint: string }}
 */
export function checkTrialDays(env, paywallSource, provider) {
  const offered = cardTrialDays(paywallSource);
  const deployed = parseTrialDays(env["BILLING_TRIAL_DAYS"]);
  const fix = `set BILLING_TRIAL_DAYS=${offered} in backend/functions/.env`;
  if (deployed === null) {
    return {
      ok: false,
      message: `BILLING_TRIAL_DAYS=${env["BILLING_TRIAL_DAYS"]} is not a whole number of days: the deploy stops on it`,
      hint: fix,
    };
  }
  if (offered === deployed) {
    return {
      ok: true,
      message:
        offered === 0
          ? "No checkout trial: BILLING_TRIAL_DAYS is 0 and paywall.config.ts offers none"
          : `BILLING_TRIAL_DAYS=${deployed} matches the trial paywall.config.ts offers`,
    };
  }
  return {
    ok: false,
    message:
      offered === 0
        ? `BILLING_TRIAL_DAYS=${deployed} starts a trial paywall.config.ts never offers`
        : `paywall.config.ts offers a ${offered}-day trial at checkout, BILLING_TRIAL_DAYS is ${deployed}`,
    hint:
      provider === "stripe"
        ? `${fix}, then pnpm firebase:deploy`
        : `${fix}, and give the recurring products the same trial in the ${provider} dashboard (the seed only sets it on products it creates)`,
  };
}

/** The return pages each provider's checkout or portal uses, with the Hosting page src/index.ts falls back to. */
const RETURN_URLS = {
  stripe: [
    ["BILLING_SUCCESS_URL", "/success"],
    ["BILLING_CANCEL_URL", "/cancel"],
    ["BILLING_PORTAL_RETURN_URL", "/portal"],
  ],
  // module:payments-polar:start
  polar: [
    ["BILLING_SUCCESS_URL", "/success"],
    ["BILLING_PORTAL_RETURN_URL", "/portal"],
  ],
  // module:payments-polar:end
  paddle: [], // module:payments-paddle
};

/**
 * The BILLING_*_URL values the provider reads. Unset is fine: the function
 * falls back to the project's own Hosting pages. A value still holding the
 * .env.example placeholder, or not a URL at all, sends buyers nowhere.
 * @param {Record<string, string | undefined>} env
 * @param {string} provider
 * @param {string | null} projectId
 * @returns {Array<{ ok: true, message: string } | { ok: false, message: string, hint: string }>}
 */
export function checkReturnUrls(env, provider, projectId) {
  const origin = `https://${projectId ?? "<project-id>"}.firebaseapp.com`;
  return (RETURN_URLS[provider] ?? RETURN_URLS.stripe).map(([name, path]) => {
    const value = env[name]?.trim() ?? "";
    if (value === "") return { ok: true, message: `${name} unset: returns to ${origin}${path}` };
    let host = null;
    try {
      host = new URL(value).hostname;
    } catch {
      /* not a URL: reported below */
    }
    if (host === null || value.includes("<your-project") || host === "example.com" || host.endsWith(".example.com")) {
      return {
        ok: false,
        message: `${name} is not a real page (${value})`,
        hint: `set it to your own page, or delete the line to use ${origin}${path}`,
      };
    }
    return { ok: true, message: `${name} set` };
  });
}

/**
 * True while the extension still carries the placeholder web config: the
 * same test utils/firebase.ts makes (`apiKey` starts with PASTE_), with the
 * WXT_FIREBASE_API_KEY override from apps/extension/.env taken into account.
 * A file this cannot read is not reported.
 * @param {string} firebaseTs apps/extension/utils/firebase.ts
 * @param {Record<string, string | undefined>} extensionEnv apps/extension/.env
 */
export function extensionFirebaseUnset(firebaseTs, extensionEnv) {
  const apiKey = extensionEnv["WXT_FIREBASE_API_KEY"] || /apiKey:\s*["']([^"']*)["']/.exec(firebaseTs)?.[1];
  return apiKey !== undefined && apiKey.startsWith("PASTE_");
}

/**
 * The events the backend handles that a registered Stripe endpoint does
 * not send (`*` sends everything).
 * @param {string[]} enabled the endpoint's enabled_events
 * @param {readonly string[]} required backend/payments/stripe/webhook.mjs EVENTS
 */
export function missingWebhookEvents(enabled, required) {
  return enabled.includes("*") ? [] : required.filter((event) => !enabled.includes(event));
}

/** Where each provider's plans are created: the fix for a plan nothing sells. */
const SEEDS = {
  stripe: "pnpm seed:stripe",
  polar: "pnpm seed:polar", // module:payments-polar
  paddle: "pnpm seed:paddle", // module:payments-paddle
};

/**
 * The plans the picker sells (site.config.ts lookup keys) against the
 * catalog the extension reads, GET /billing/prices. A key it does not list
 * has nothing purchasable behind it (never seeded, or its price or product
 * archived), and the picker shows the plan as unavailable. A credits or
 * metered plan without a credit amount would sell as something else.
 * @param {string[]} keys
 * @param {Array<{ lookupKey: string, credits: number | null, monthlyCredits: number | null }>} prices
 * @param {string} provider
 * @returns {Array<{ ok: true, message: string } | { ok: false, message: string, hint: string }>}
 */
export function checkPlans(keys, prices, provider) {
  const seed = SEEDS[provider] ?? SEEDS.stripe;
  return keys.map((key) => {
    const price = prices.find((p) => p.lookupKey === key);
    if (price === undefined) {
      return {
        ok: false,
        message: `${key}: nothing purchasable carries this lookup key (not seeded, or archived)`,
        hint: `${seed} creates what is missing; an archived price or product comes back in the ${provider} dashboard`,
      };
    }
    if (/credits|metered/.test(key) && price.credits === null && price.monthlyCredits === null) {
      return {
        ok: false,
        message: `${key} carries no credits or monthly_credits amount (a whole number above 0)`,
        hint: `set it on the plan in the ${provider} dashboard, or reseed with ${seed}`,
      };
    }
    return { ok: true, message: `${key} is on sale` };
  });
}
