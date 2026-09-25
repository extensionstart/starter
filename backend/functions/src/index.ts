/**
 * ExtensionStart Cloud Functions v2: the API both backends serve
 * (routes.ts) behind one onRequest function. This file wires the routes'
 * ports to firebase-admin (Firestore, Firebase Auth), builds the payment
 * adapter from the deploy's secrets, and adds /uninstall, the one route only
 * this backend serves.
 */
import { onRequest } from "firebase-functions/v2/https";
import { defineSecret } from "firebase-functions/params";
import { logger } from "firebase-functions";
import { getRequestListener, type HttpBindings } from "@hono/node-server";
import { initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { getFirestore, FieldValue } from "firebase-admin/firestore";
import type { Context } from "hono";
import { createApi } from "./routes.js";
import { parseUninstallFeedback } from "./uninstall-feedback.js";
import { usageMerge } from "./usage-merge.js";
import { consumeFromDoc, consumeLedgerId } from "./billing/credits.js";
import { createAuthClaimsWriter, createFirestoreEntitlementStore } from "./billing/firestore-store.js";
import { billingFromEnv } from "./billing/provider.js";
import { hydrateDoc } from "./billing/types.js";

initializeApp();

// Evaluated once per cold start AND once during the deploy's code analysis:
// firebase-tools hands both the values of backend/functions/.env (and
// .env.<project-id>), so a bad PAYMENT_PROVIDER or BILLING_TRIAL_DAYS fails
// the deploy. Dropped-billing buyers set BILLING_DISABLED=true there and
// deploy without any provider secrets.
const billingDisabled = process.env["BILLING_DISABLED"] === "true";

// Fallback return URLs when BILLING_*_URL env is unset: the project's own
// Firebase Hosting origin (backend/firebase-hosting ships the /success,
// /cancel and /portal pages there; cleanUrls serves them extensionless).
// Firebase sets GCLOUD_PROJECT on every deployed and emulated function.
const billing = billingFromEnv(
  (name) => process.env[name],
  (page) => {
    const project = process.env["GCLOUD_PROJECT"];
    if (!project) throw new Error("[billing] GCLOUD_PROJECT is not set: no Hosting origin to return to");
    return `https://${project}.firebaseapp.com/${page}`;
  },
);

/**
 * Secrets are DECLARED lazily, not just bound lazily. `defineSecret`
 * registers a deploy-time param, and the Firebase CLI (firebase-tools 15.30,
 * verified) demands a value for every declared secret param whether or not
 * a function binds it: a non-interactive deploy fails, an interactive one
 * prompts for a value. Declaring only the active provider's pair, and none
 * with billing disabled, is what lets a Stripe buyer deploy without Polar or
 * Paddle secrets and a dropped-billing buyer deploy with no secrets at all.
 */
const providerSecrets = billingDisabled ? [] : billing.secretNames.map((name) => defineSecret(name));

/**
 * firebase-functions body-parses every request before Hono sees it, so the
 * node stream is already consumed — read the parsed body / rawBody off the
 * incoming message instead of c.req.json() / c.req.text().
 */
function incoming(c: Context): HttpBindings["incoming"] & { rawBody?: Buffer; body?: unknown } {
  return (c.env as HttpBindings).incoming;
}

const app = createApi({
  billingDisabled,
  // Called on the first billing request: secrets resolve at runtime only.
  createAdapter() {
    const [key, webhook] = providerSecrets;
    if (key === undefined || webhook === undefined) throw new Error("[billing] no provider secrets are declared");
    return billing.createAdapter([key.value(), webhook.value()]);
  },
  readJson: (c) => Promise.resolve(incoming(c).body),
  readRawBody: (c) => Promise.resolve(incoming(c).rawBody),

  async verifyToken(token) {
    try {
      const decoded = await getAuth().verifyIdToken(token);
      return { uid: decoded.uid, ...(decoded.email !== undefined ? { email: decoded.email } : {}) };
    } catch {
      return null;
    }
  },

  store: createFirestoreEntitlementStore(),
  claims: createAuthClaimsWriter(),

  // One Firestore transaction: the ledger entry
  // (customers/{uid}/credit_ledger/consume_<key>) and the decremented doc
  // commit together, so a retried key finds its entry and replays it.
  consumeCredits(uid, request) {
    const db = getFirestore();
    const customerRef = db.doc(`customers/${uid}`);
    const ledgerRef = customerRef.collection("credit_ledger").doc(consumeLedgerId(request.idempotencyKey));
    return db.runTransaction(async (tx) => {
      const [ledgerSnapshot, customerSnapshot] = await Promise.all([tx.get(ledgerRef), tx.get(customerRef)]);
      if (ledgerSnapshot.exists) {
        const entry = ledgerSnapshot.data() as { balanceAfter: number; allowance: number | null };
        return { ok: true, balance: entry.balanceAfter, allowance: entry.allowance };
      }
      const doc = hydrateDoc(customerSnapshot.data());
      const outcome = consumeFromDoc(doc, request.amount);
      if (!outcome.ok) return { ok: false, balance: outcome.balance, allowance: doc.creditsAllowance };
      tx.set(customerRef, outcome.doc);
      tx.set(ledgerRef, {
        type: "consume",
        feature: request.feature,
        amount: request.amount,
        balanceAfter: outcome.doc.creditsRemaining,
        allowance: outcome.doc.creditsAllowance,
        at: FieldValue.serverTimestamp(),
      });
      return { ok: true, balance: outcome.doc.creditsRemaining, allowance: outcome.doc.creditsAllowance };
    });
  },

  // Into usage/{uid}. A transaction only for lastEventAt: Firestore has no
  // max transform, and a batch that arrives late must not move it back.
  async recordUsage(uid, usage) {
    const db = getFirestore();
    const ref = db.doc(`usage/${uid}`);
    await db.runTransaction(async (tx) => {
      const previous: unknown = (await tx.get(ref)).get("lastEventAt");
      tx.set(
        ref,
        usageMerge(usage, previous, (by) => FieldValue.increment(by)),
        { merge: true },
      );
    });
  },

  // Revokes the refresh tokens; other devices' sessions end when their
  // current ID tokens expire (≤1h).
  revokeSessions: (uid) => getAuth().revokeRefreshTokens(uid),

  log: logger,
});

/**
 * POST /uninstall  { reason, details?, version?, browser?, daysInstalled? }
 * Uninstall-survey intake from the hosting page (uninstall.html). Anonymous
 * — the submitter has already uninstalled, so there is no token to verify;
 * the parser caps every field.
 */
app.post("/uninstall", async (c) => {
  const feedback = parseUninstallFeedback(incoming(c).body);
  if (feedback === null) return c.json({ error: "invalid body" }, 400);

  await getFirestore()
    .collection("uninstall_feedback")
    .add({ ...feedback, receivedAt: FieldValue.serverTimestamp() });
  return c.json({ ok: true });
});

export const api = onRequest(
  {
    region: "us-central1",
    maxInstances: 10,
    // BILLING_DISABLED=true (backend/functions/.env — set it when you dropped
    // the billing module) removes the secret bindings: the Firebase CLI loads
    // .env during deploy-time codebase analysis, so this evaluates BEFORE the
    // deploy would otherwise demand the provider's two secrets exist.
    secrets: providerSecrets,
    // Public by design: Cloud Run would otherwise 403 anonymous callers.
    // Authorization happens in-app (Bearer ID tokens / webhook signatures).
    invoker: "public",
  },
  getRequestListener(app.fetch),
);
