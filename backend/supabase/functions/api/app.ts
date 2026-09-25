/**
 * ExtensionStart on Supabase: the API both backends serve (core/routes.ts,
 * the same routes the Firebase backend runs) on an Edge Function, plus the
 * checkout return pages /return/success, /return/cancel, /return/portal
 * (what Firebase Hosting serves on the other stack; no website needed).
 *
 * This file wires the routes' ports to Supabase: the Postgres store,
 * auth-metadata claims, access-token verification, the usage RPC, and
 * global sign-out. JWT enforcement is off at the platform level
 * (config.toml) because not every caller has a Supabase token:
 * /billing/webhook authenticates by the provider's signature, and /health,
 * /billing/prices and the /return pages are public. The routes that act for
 * a user check the bearer token themselves, exactly like the Firebase
 * backend.
 *
 * A factory, so nothing here reads the environment or opens a client on
 * import: index.ts hands it the service client and the secrets, and the
 * tests (backend/supabase/tests) hand it a fake client and a fake adapter.
 */
import { consumeFromDoc, consumeLedgerId } from "./core/credits.ts";
import { billingFromEnv } from "./core/provider.ts";
import { createApi } from "./core/routes.ts";
import { DEFAULT_ENTITLEMENTS, type BillingAdapter } from "./core/types.ts";
import { RETURN_PAGES } from "./return-pages.ts";
import {
  applyCustomerTxn,
  createSupabaseClaimsWriter,
  createSupabaseEntitlementStore,
  readCustomer,
  type SupabaseClient,
} from "./store.ts";

export interface AppDeps {
  /** The service-role client: auth admin, the tables, and their RPCs. */
  supabase: SupabaseClient;
  /** The function's secrets and settings (Deno.env in production). */
  env: (name: string) => string | undefined;
  /** The payment adapter; built from the secrets on first use when omitted. */
  adapter?: BillingAdapter;
}

export function createApp({ supabase, env, adapter }: AppDeps) {
  // Dropped-billing buyers set BILLING_DISABLED=true and deploy without any
  // provider secrets (the Firebase backend's .env switch, as a function secret).
  const billingDisabled = env("BILLING_DISABLED") === "true";

  function requiredEnv(name: string): string {
    const value = env(name);
    if (value === undefined || value === "") {
      throw new Error(`[api] ${name} is not set (supabase secrets set ${name}=…)`);
    }
    return value;
  }

  // Read at start: a bad PAYMENT_PROVIDER or BILLING_TRIAL_DAYS secret fails
  // the function loudly instead of billing wrong. Fallback return URLs when
  // BILLING_*_URL is unset: this function's own /return/* pages, the
  // counterpart of the Firebase backend's Hosting fallback. SUPABASE_URL is
  // set on every deployed function (the service client cannot start
  // without it).
  const billing = billingFromEnv(env, (page) => `${requiredEnv("SUPABASE_URL")}/functions/v1/api/return/${page}`);

  function createAdapter(): BillingAdapter {
    const [key, webhook] = billing.secretNames;
    return billing.createAdapter([requiredEnv(key), requiredEnv(webhook)]);
  }

  const app = createApi(
    {
      billingDisabled,
      // Called on the first billing request: secrets resolve at runtime only.
      createAdapter: adapter === undefined ? createAdapter : () => adapter,
      readJson: (c) => c.req.json().catch(() => undefined),
      readRawBody: (c) => c.req.text(),

      async verifyToken(token) {
        const { data, error } = await supabase.auth.getUser(token);
        if (error || data.user === null) return null;
        // Anonymous users carry email: "" (not undefined) — an empty string must
        // never reach Stripe's customer_email.
        return { uid: data.user.id, ...(data.user.email ? { email: data.user.email } : {}) };
      },

      store: createSupabaseEntitlementStore(supabase),
      claims: createSupabaseClaimsWriter(supabase),

      // Compare-and-swap on the customers row; the ledger row lands in the
      // same apply_customer_txn transaction, so a retried key finds its entry
      // and replays it.
      async consumeCredits(uid, request) {
        const ledgerId = consumeLedgerId(request.idempotencyKey);
        for (let attempt = 0; attempt < 5; attempt += 1) {
          const { data: recorded, error: ledgerError } = await supabase
            .from("credit_ledger")
            .select("entry")
            .eq("uid", uid)
            .eq("id", ledgerId)
            .maybeSingle();
          if (ledgerError) throw new Error(`[api] credit_ledger read failed: ${ledgerError.message}`);
          if (recorded !== null) {
            const entry = recorded.entry as { balanceAfter: number; allowance: number | null };
            return { ok: true, balance: entry.balanceAfter, allowance: entry.allowance };
          }

          const row = await readCustomer(supabase, uid);
          const doc = row.doc ?? DEFAULT_ENTITLEMENTS;
          const outcome = consumeFromDoc(doc, request.amount);
          if (!outcome.ok) return { ok: false, balance: outcome.balance, allowance: doc.creditsAllowance };

          const applied = await applyCustomerTxn(supabase, uid, row.rev, outcome.doc, {
            id: ledgerId,
            entry: {
              type: "consume",
              feature: request.feature,
              amount: request.amount,
              balanceAfter: outcome.doc.creditsRemaining,
              allowance: outcome.doc.creditsAllowance,
              at: Date.now(),
            },
          });
          if (applied) {
            return { ok: true, balance: outcome.doc.creditsRemaining, allowance: outcome.doc.creditsAllowance };
          }
          // rev conflict: a webhook landed between read and write — retry.
        }
        throw new Error(`[api] /credits/consume for ${uid} kept conflicting`);
      },

      // Into the usage row, in one RPC.
      async recordUsage(uid, { counts, sessions, lastEventAt }) {
        const { error } = await supabase.rpc("increment_usage", {
          p_uid: uid,
          p_counts: counts,
          p_sessions: sessions,
          p_last_event_at: lastEventAt,
        });
        if (error) throw new Error(`[api] increment_usage failed: ${error.message}`);
      },

      // Global sign-out invalidates the refresh tokens; other devices' sessions
      // end when their current access tokens expire.
      async revokeSessions(_uid, token) {
        const { error } = await supabase.auth.admin.signOut(token, "global");
        if (error) throw new Error(`[api] global sign-out failed: ${error.message}`);
      },

      log: console,
    },
    // Functions are served at /functions/v1/<name>/…; the base path keeps the
    // route definitions identical to the Firebase backend's.
    "/api",
  );

  /**
   * The checkout return pages, the same three the Firebase stack serves from
   * Hosting (generated from them: return-pages.ts): what the provider
   * redirects to after paying, cancelling, or leaving the customer portal. The
   * extension that opened the tab closes it on arrival (utils/checkout-tabs.ts
   * matches the trailing /success, /cancel, /portal); a page cannot close
   * itself after a provider redirect chain. No scripts, no data, plain HTML.
   */
  app.get("/return/:page", (c) => {
    const name = c.req.param("page");
    // Own keys only: "constructor" must 404, not reach the prototype.
    const page = Object.hasOwn(RETURN_PAGES, name) ? RETURN_PAGES[name] : undefined;
    if (page === undefined) return c.text("Not found", 404);
    c.header("Cache-Control", "no-store");
    return c.html(page);
  });

  return app;
}
