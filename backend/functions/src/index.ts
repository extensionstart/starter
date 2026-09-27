/**
 * The API (routes.ts) as one Cloud Functions v2 onRequest function. This
 * file wires the routes' ports to Firestore and Firebase Auth, builds the
 * payment adapter from the deploy's secrets, and adds /uninstall, the one
 * route only this backend serves.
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

// This module runs on every cold start and also during the deploy's code
// analysis, and both see the values in .env (and .env.<project-id>). So a
// bad PAYMENT_PROVIDER or BILLING_TRIAL_DAYS fails the deploy, and
// BILLING_DISABLED=true there lets a free extension deploy without secrets.
const billingDisabled = process.env["BILLING_DISABLED"] === "true";

// A BILLING_*_URL left unset returns to the project's own Hosting pages
// (backend/firebase-hosting). Firebase sets GCLOUD_PROJECT on every
// deployed and emulated function.
const billing = billingFromEnv(
  (name) => process.env[name],
  (page) => {
    const project = process.env["GCLOUD_PROJECT"];
    if (!project) throw new Error("[billing] GCLOUD_PROJECT is not set: no Hosting origin to return to");
    return `https://${project}.firebaseapp.com/${page}`;
  },
);

// Only the active provider's two secrets are declared, and none with
// billing disabled. The Firebase CLI demands a value for every secret
// `defineSecret` declares, bound or not (a non-interactive deploy fails, an
// interactive one prompts), so declaring the other providers' would block
// the deploy.
const providerSecrets = billingDisabled ? [] : billing.secretNames.map((name) => defineSecret(name));

/**
 * firebase-functions parses every body before Hono sees it, so the stream is
 * already consumed. Read the parsed body and rawBody off the incoming
 * message, never c.req.json() or c.req.text().
 */
function incoming(c: Context): HttpBindings["incoming"] & { rawBody?: Buffer; body?: unknown } {
  return (c.env as HttpBindings).incoming;
}

const app = createApi({
  billingDisabled,
  createAdapter() {
    const [key, webhook] = providerSecrets;
    // Unreachable in practice: with billing disabled the routes answer 501 first.
    if (key === undefined || webhook === undefined) {
      throw new Error("[billing] BILLING_DISABLED=true: no provider secrets");
    }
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

  // The ledger entry (customers/{uid}/credit_ledger/consume_<key>) and the
  // spent doc commit in one transaction, so a retried key finds its entry
  // and replays it.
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

  // Into usage/{uid}. The transaction is for lastEventAt only: Firestore has
  // no max transform, and a batch that arrives late must not move it back.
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

  // Other devices' sessions end when their current ID tokens expire (within an hour).
  revokeSessions: (uid) => getAuth().revokeRefreshTokens(uid),

  log: logger,
});

/**
 * POST /uninstall { reason, details?, version?, browser?, plan?, daysInstalled? }
 * The uninstall survey's answer (firebase-hosting/public/uninstall.html).
 * Anonymous: the extension is gone, so there is no token to check. The
 * parser caps every field.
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
    secrets: providerSecrets,
    // Public, or Cloud Run answers anonymous callers with 403. The routes
    // authorize in-app (bearer ID tokens, webhook signatures).
    invoker: "public",
  },
  getRequestListener(app.fetch),
);
