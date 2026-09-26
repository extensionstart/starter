/**
 * Backend doctor (`pnpm run doctor`) — verifies the whole billing chain is
 * actually live, the same checks a human (or an AI agent) would do by hand:
 *
 *   firebase project selected (and YOURS, not the placeholder) →
 *   .env read + return URLs real or unset → checkout trial matches the paywall →
 *   secrets exist → API deployed + public → webhook route validates
 *   signatures → the plans the picker sells are on sale (GET /billing/prices)
 *   → Stripe webhook registered with every event the backend handles
 *
 * Exit 0 = everything green. Run after setup or whenever billing misbehaves.
 * With BILLING_DISABLED=true in .env the billing checks are skipped.
 */
import { existsSync, readFileSync } from "node:fs";
import process from "node:process";
import { parseEnv } from "node:util";
import { firebaseSecret } from "../../payments/deploy-env.mjs";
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

// 1. Project — must be selected AND yours (not the checked-in placeholder).
let projectId = resolveProjectId();
const guardMessage = projectGuardError(projectId);
if (guardMessage) {
  bad(guardMessage.split("\n")[0], "run `firebase use <your-project-id>` in backend/functions");
  projectId = null; // every project-scoped check below would test the wrong project
} else {
  ok(`Firebase project: ${projectId}`);
}

// 2. Local env: .env, then .env.<project-id> on top, the files the Firebase
// CLI deploys with (both gitignored). Every setting has a default, so no
// file deploys too: Stripe, the Hosting return pages, no trial.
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
  ok("BILLING_DISABLED=true — skipping the billing checks");
}

// Each provider this clone ships, with its two secrets (src/billing/provider.ts).
const PROVIDER_SECRETS = {
  stripe: ["STRIPE_SECRET_KEY", "STRIPE_WEBHOOK_SECRET"],
  polar: ["POLAR_ACCESS_TOKEN", "POLAR_WEBHOOK_SECRET"], // module:payments-polar
  paddle: ["PADDLE_API_KEY", "PADDLE_WEBHOOK_SECRET"], // module:payments-paddle
};

// One provider per deploy (stripe default) — the secret names and the
// webhook check below follow it.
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

  // The checkout trial must be the one the paywall offers (best-effort:
  // only when the extension app is present, e.g. not in standalone deploys).
  const paywallConfigPath = "../../apps/extension/paywall.config.ts";
  if (existsSync(paywallConfigPath)) {
    report(checkTrialDays(env, readFileSync(paywallConfigPath, "utf8"), provider));
  }
}

// Extension config drift (best-effort, warning only — not a billing failure)
const firebaseTsPath = "../../apps/extension/utils/firebase.ts";
if (
  existsSync(firebaseTsPath) &&
  extensionFirebaseUnset(readFileSync(firebaseTsPath, "utf8"), readEnv("../../apps/extension/.env"))
) {
  warn(
    "the extension still has the placeholder Firebase config: sign-in and billing stay off",
    "paste YOUR Firebase web config into apps/extension/utils/firebase.ts (TODO marker)",
  );
}

// 3. Secrets — the active provider's pair only.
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

// 4. API deployed + publicly invokable
if (apiUrl) {
  try {
    const response = await fetch(`${apiUrl}/health`);
    apiLive = response.ok;
    if (response.ok) ok(`API live: GET /health → ${response.status}`);
    else if (response.status === 403)
      bad(
        "API returns 403",
        "invoker not public — redeploy (invoker: 'public' is set in src/index.ts); IAM can take ~1min to propagate",
      );
    else if (response.status === 404) bad("API not deployed", "pnpm firebase:deploy");
    else bad(`GET /health → ${response.status}`);
  } catch (error) {
    bad(`API unreachable: ${error.message}`);
  }
}

if (apiLive && !billingDisabled) {
  // 5. Webhook route rejects unsigned posts (proves route + secret wiring)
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

  // 6. The plans the picker sells (site.config.ts → pricing.plans), checked
  // the way the extension sees them: GET /billing/prices lists what the
  // provider has on sale, on every provider.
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

// 7. The Stripe webhook endpoint (any other provider's webhook is created
// in its dashboard): registered for this API, with every event mapEvent
// acts on. Endpoints created before a newer handler (invoice.paid for the
// monthly credit allowance, say) miss its events silently.
if (stripeKey && apiUrl && !billingDisabled) {
  const response = await fetch("https://api.stripe.com/v1/webhook_endpoints?limit=100", {
    headers: { Authorization: `Basic ${Buffer.from(`${stripeKey}:`).toString("base64")}` },
  });
  const endpoints = await response.json();
  const registered = (endpoints.data ?? []).find((e) => e.url === `${apiUrl}/billing/webhook`);
  if (!registered) {
    bad("Stripe webhook not registered for this API URL", "pnpm stripe:webhook");
  } else {
    ok(`Stripe webhook registered (${registered.id}, ${registered.enabled_events.length} events)`);
    const missingEvents = missingWebhookEvents(registered.enabled_events ?? [], EVENTS);
    if (missingEvents.length > 0) {
      bad(
        `Webhook missing events: ${missingEvents.join(", ")}`,
        "add them to the endpoint in the Stripe dashboard (Developers → Webhooks; the signing secret stays), or delete it and rerun `pnpm stripe:webhook`",
      );
    }
  }
}

console.log(failures === 0 ? "\nAll green — billing chain is live." : `\n${failures} problem(s) found.`);
process.exit(failures === 0 ? 0 : 1);
