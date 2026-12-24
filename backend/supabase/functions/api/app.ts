/**
 * The API (core/routes.ts) on a Supabase Edge Function, plus the pages
 * checkout and a confirmation email end on (/return/…), so neither needs a
 * website. This file wires the routes' ports to Postgres, auth app_metadata
 * and Supabase Auth.
 *
 * The platform's JWT check is off (config.toml) because not every caller
 * has a Supabase token: the webhook proves itself with the provider's
 * signature, and /health, /billing/prices and the return pages are public.
 * The routes that act for a user check the bearer token themselves.
 *
 * A factory, so importing it reads no environment and opens no client:
 * index.ts passes the real ones, the tests pass fakes.
 */
import { consumeFromDoc, consumeLedgerId } from "./core/credits.ts";
import { billingFromEnv } from "./core/provider.ts";
import { createApi } from "./core/routes.ts";
import { DEFAULT_ENTITLEMENTS, type BillingAdapter } from "./core/types.ts";
import {
  applyCustomerTxn,
  createSupabaseClaimsWriter,
  createSupabaseEntitlementStore,
  MAX_CAS_RETRIES,
  readCustomer,
  type SupabaseClient,
} from "./store.ts";

/** One plain sentence or two each: on its own domain Supabase shows a function's HTML as source. */
const RETURN_PAGES: Record<string, string> = {
  success: "Payment successful. Your purchase reaches the extension within a few seconds. You can close this tab.",
  cancel: "Checkout canceled. No charge was made and your plan has not changed. You can close this tab.",
  portal: "Billing is up to date. Your changes reach the extension within a few seconds. You can close this tab.",
  confirmed: "Your email is confirmed. Go back to the extension and sign in. You can close this tab.",
  expired:
    "This link has expired or was used before. Go back to the extension and try to sign in. If that does not work, create the account again to get a new link.",
};

export interface AppDeps {
  /** The service-role client: auth admin, the tables, and their RPCs. */
  supabase: SupabaseClient;
  /** The function's secrets and settings (Deno.env in production). */
  env: (name: string) => string | undefined;
  /** The payment adapter; built from the secrets on first use when omitted. */
  adapter?: BillingAdapter;
}

export function createApp({ supabase, env, adapter }: AppDeps) {
  // A free extension sets the BILLING_DISABLED=true secret and needs no provider secrets.
  const billingDisabled = env("BILLING_DISABLED") === "true";

  function requiredEnv(name: string): string {
    const value = env(name);
    if (value === undefined || value === "") {
      throw new Error(`[api] ${name} is not set (supabase secrets set ${name}=…)`);
    }
    return value;
  }

  // Read at start, so a bad PAYMENT_PROVIDER or BILLING_TRIAL_DAYS stops the
  // function instead of billing wrong. A BILLING_*_URL left unset returns to
  // this function's own /return pages. Supabase sets SUPABASE_URL on every
  // deployed function.
  const billing = billingFromEnv(env, (page) => `${requiredEnv("SUPABASE_URL")}/functions/v1/api/return/${page}`);

  function createAdapter(): BillingAdapter {
    const [key, webhook] = billing.secretNames;
    return billing.createAdapter([requiredEnv(key), requiredEnv(webhook)]);
  }

  const app = createApi(
    {
      billingDisabled,
      createAdapter: adapter === undefined ? createAdapter : () => adapter,
      readJson: (c) => c.req.json().catch(() => undefined),
      readRawBody: (c) => c.req.text(),

      async verifyToken(token) {
        const { data, error } = await supabase.auth.getUser(token);
        if (error || data.user === null) return null;
        // An anonymous user's email is "", which must never reach a provider.
        return { uid: data.user.id, ...(data.user.email ? { email: data.user.email } : {}) };
      },

      store: createSupabaseEntitlementStore(supabase),
      claims: createSupabaseClaimsWriter(supabase),

      // A compare-and-swap on the customers row. The ledger row lands in the
      // same apply_customer_txn transaction, so a retried key finds its
      // entry and replays it.
      async consumeCredits(uid, request) {
        const ledgerId = consumeLedgerId(request.idempotencyKey);
        for (let attempt = 0; attempt < MAX_CAS_RETRIES; attempt += 1) {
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
          // A webhook wrote the row between the read and the write: read again.
        }
        throw new Error(`[api] /credits/consume for ${uid} kept conflicting`);
      },

      async recordUsage(uid, { counts, sessions, lastEventAt }) {
        const { error } = await supabase.rpc("increment_usage", {
          p_uid: uid,
          p_counts: counts,
          p_sessions: sessions,
          p_last_event_at: lastEventAt,
        });
        if (error) throw new Error(`[api] increment_usage failed: ${error.message}`);
      },

      // Other devices' sessions end when their current access tokens expire.
      async revokeSessions(_uid, token) {
        const { error } = await supabase.auth.admin.signOut(token, "global");
        if (error) throw new Error(`[api] global sign-out failed: ${error.message}`);
      },

      log: console,
    },
    // Supabase serves the function at /functions/v1/api/…
    "/api",
  );

  /**
   * Where the provider sends the user after paying, canceling, or leaving
   * the customer portal, and where the link in a confirmation email ends
   * (the project's Site URL, which the setup wizard points at
   * /return/confirmed). The user closes the tab.
   */
  app.get("/return/:page", (c) => {
    // Supabase Auth adds an error to the address when the link is too old or was used.
    const name = c.req.query("error_code") === undefined ? c.req.param("page") : "expired";
    // Own keys only: "constructor" must 404, not reach the prototype.
    const page = Object.hasOwn(RETURN_PAGES, name) ? RETURN_PAGES[name] : undefined;
    if (page === undefined) return c.text("Not found", 404);
    c.header("Cache-Control", "no-store");
    return c.text(page);
  });

  return app;
}
