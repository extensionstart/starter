/**
 * `pnpm run doctor`: checks that the billing chain is live, the way you
 * would by hand. It checks the selected Firebase project, the .env values
 * (return URLs, the checkout trial against paywall.config.ts), the provider
 * secrets, the deployed API, the webhook route's signature check, the plans
 * the picker sells, and the Stripe webhook's events.
 *
 * Exits 0 when everything passes. With BILLING_DISABLED=true in .env it
 * skips the billing checks.
 */
import { existsSync, readFileSync } from "node:fs";
import process from "node:process";
import { parseEnv } from "node:util";
import { firebaseSecret } from "../../payments/deploy-env.mjs";
import { stripeApi } from "../../payments/stripe/api.mjs";
import { EVENTS } from "../../payments/stripe/webhook.mjs";
import { projectGuardError, resolveProjectId } from "./check-project.mjs";
import {
  checkPlans,
  checkReturnUrls,
  checkTrialDays,
  extensionFirebaseUnset,
  missingWebhookEvents,
} from "./doctor-checks.mjs";

let failures = 0;
const ok = (msg) => console.log(`  ✓ ${msg}`);
const warn = (msg, hint) => {
  console.log(`  ! ${msg}`);
  if (hint) console.log(`    → ${hint}`);
};
const bad = (msg, hint) => {
  failures++;
  console.log(`  ✗ ${msg}`);
  if (hint) console.log(`    → ${hint}`);
};
const report = (check) => (check.ok ? ok(check.message) : bad(check.message, check.hint));
const readEnv = (file) => (existsSync(file) ? parseEnv(readFileSync(file, "utf8")) : {});

console.log("ExtensionStart backend doctor\n");

// The project: selected, and yours (not the checked-in placeholder).
let projectId = resolveProjectId();
const guardMessage = projectGuardError(projectId);
if (guardMessage) {
  bad(guardMessage.split("\n")[0], "run `firebase use <your-project-id>` in backend/functions");
  projectId = null; // the project-scoped checks below would test the wrong project
} else {
  ok(`Firebase project: ${projectId}`);
}

// .env, then .env.<project-id> over it: the files the Firebase CLI deploys
// with. Every setting has a default, so the deploy works without them.
const envFiles = [".env", ...(projectId ? [`.env.${projectId}`] : [])].filter((file) => existsSync(file));
const env = Object.assign({}, ...envFiles.map(readEnv));
if (envFiles.length > 0) {
  ok(`${envFiles.join(" + ")} read`);
} else {
  warn(
    "backend/functions/.env missing: the deploy runs on the defaults (Stripe, the Hosting return pages, no trial)",
    "cp .env.example .env to change them",
  );
}

const billingDisabled = env["BILLING_DISABLED"] === "true";
if (billingDisabled) {
  ok("BILLING_DISABLED=true: skipping the billing checks");
}

// Each provider this clone ships, with its two secrets (as in src/billing/provider.ts).
const PROVIDER_SECRETS = {
  stripe: ["STRIPE_SECRET_KEY", "STRIPE_WEBHOOK_SECRET"],
  polar: ["POLAR_ACCESS_TOKEN", "POLAR_WEBHOOK_SECRET"], // module:payments-polar
  paddle: ["PADDLE_API_KEY", "PADDLE_WEBHOOK_SECRET"], // module:payments-paddle
};

// One provider per deploy, Stripe by default. The checks below follow it.
const provider = env["PAYMENT_PROVIDER"] || "stripe";
if (!Object.hasOwn(PROVIDER_SECRETS, provider)) {
  bad(
    `PAYMENT_PROVIDER=${provider} names no provider: the deploy stops on it`,
    `use ${Object.keys(PROVIDER_SECRETS).join(", ")}`,
  );
} else if (!billingDisabled) {
  ok(`Payment provider: ${provider}`);
}

if (!billingDisabled) {
  checkReturnUrls(env, provider, projectId).forEach(report);

  // The checkout trial must be the one the paywall offers (checked when the
  // extension is in this repo).
  const paywallConfigPath = "../../apps/extension/paywall.config.ts";
  if (existsSync(paywallConfigPath)) {
    report(checkTrialDays(env, readFileSync(paywallConfigPath, "utf8"), provider));
  }
}

// A warning, not a failure: the extension still has the placeholder config.
const firebaseTsPath = "../../apps/extension/utils/firebase.ts";
if (
  existsSync(firebaseTsPath) &&
  extensionFirebaseUnset(readFileSync(firebaseTsPath, "utf8"), readEnv("../../apps/extension/.env"))
) {
  warn(
    "the extension still has the placeholder Firebase config: sign-in and billing stay off",
    "paste your Firebase web config into apps/extension/utils/firebase.ts (the TODO marker)",
  );
}

// The active provider's two secrets.
let stripeKey = null;
if (projectId && !billingDisabled) {
  for (const name of PROVIDER_SECRETS[provider] ?? PROVIDER_SECRETS.stripe) {
    const value = firebaseSecret(name);
    if (value !== null) {
      if (name === "STRIPE_SECRET_KEY") stripeKey = value;
      ok(`Secret ${name} is set`);
    } else {
      bad(
        `Secret ${name} missing`,
        name === "STRIPE_WEBHOOK_SECRET"
          ? "pnpm stripe:webhook (registers the endpoint and stores this secret)"
          : `firebase functions:secrets:set ${name}`,
      );
    }
  }
}

const apiUrl = projectId ? `https://us-central1-${projectId}.cloudfunctions.net/api` : null;
let apiLive = false;

// The API: deployed, and callable by anyone.
if (apiUrl) {
  try {
    const response = await fetch(`${apiUrl}/health`);
    apiLive = response.ok;
    if (response.ok) ok(`API live: GET /health → ${response.status}`);
    else if (response.status === 403)
      bad(
        "API returns 403",
        "the invoker is not public: pnpm firebase:deploy again (src/index.ts sets invoker: 'public'); IAM can take a minute",
      );
    else if (response.status === 404) bad("API not deployed", "pnpm firebase:deploy");
    else bad(`GET /health → ${response.status}`);
  } catch (error) {
    bad(`API unreachable: ${error.message}`);
  }
}

if (apiLive && !billingDisabled) {
  // An unsigned POST to the webhook must be refused: the route is up and checks signatures.
  try {
    const response = await fetch(`${apiUrl}/billing/webhook`, { method: "POST", body: "{}" });
    if (response.status === 400) ok("Webhook route validates signatures (unsigned → 400)");
    else if (response.status === 501)
      bad(
        "Webhook route answers 501 (deployed with BILLING_DISABLED=true)",
        "unset BILLING_DISABLED in .env and pnpm firebase:deploy",
      );
    else bad(`POST /billing/webhook → ${response.status} (expected 400)`);
  } catch (error) {
    bad(`Webhook route unreachable: ${error.message}`);
  }

  // The plans the picker sells (site.config.ts pricing.plans), checked the
  // way the extension sees them: through GET /billing/prices.
  let keys = ["premium_monthly", "premium_yearly", "premium_lifetime"];
  const siteConfigTs = "../../apps/extension/site.config.ts";
  if (existsSync(siteConfigTs)) {
    const configured = [...readFileSync(siteConfigTs, "utf8").matchAll(/lookupKey:\s*"([^"]+)"/g)].map((m) => m[1]);
    if (configured.length > 0) keys = [...new Set(configured)];
  }
  try {
    const response = await fetch(`${apiUrl}/billing/prices`);
    if (response.ok) checkPlans(keys, (await response.json()).prices ?? [], provider).forEach(report);
    else bad(`GET /billing/prices → ${response.status}`, "the function's log names the cause: firebase functions:log");
  } catch (error) {
    bad(`GET /billing/prices failed: ${error.message}`);
  }
}

// The Stripe webhook endpoint (other providers' webhooks are created in
// their dashboards): registered for this API, with every event the backend
// acts on. An endpoint created before the kit handled an event (invoice.paid
// for the monthly credit allowance, say) never receives it.
if (stripeKey && apiUrl && !billingDisabled) {
  try {
    const { data: endpoints } = await stripeApi(stripeKey, "webhook_endpoints?limit=100");
    const registered = endpoints.find((endpoint) => endpoint.url === `${apiUrl}/billing/webhook`);
    if (!registered) {
      bad("Stripe webhook not registered for this API URL", "pnpm stripe:webhook");
    } else if (registered.status === "disabled") {
      bad(
        `Stripe webhook disabled (${registered.id}): a payment unlocks nothing`,
        "enable it in the Stripe dashboard (Developers → Webhooks), then resend the events it missed",
      );
    } else {
      const enabled = registered.enabled_events ?? [];
      ok(`Stripe webhook registered (${registered.id}, ${enabled.length} events)`);
      const missingEvents = missingWebhookEvents(enabled, EVENTS);
      if (missingEvents.length > 0) {
        bad(
          `Webhook missing events: ${missingEvents.join(", ")}`,
          "add them to the endpoint in the Stripe dashboard (Developers → Webhooks; the signing secret stays), or delete it and rerun `pnpm stripe:webhook`",
        );
      }
    }
  } catch (error) {
    bad(
      `The Stripe webhook could not be checked: ${error.message}`,
      "if Stripe refuses the key, set it again: firebase functions:secrets:set STRIPE_SECRET_KEY",
    );
  }
}

console.log(failures === 0 ? "\nAll green: the billing chain is live." : `\n${failures} problem(s) found.`);
process.exit(failures === 0 ? 0 : 1);
