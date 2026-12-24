/**
 * The entitlement ports on Postgres and Supabase Auth.
 *
 * Every server write to customers is a compare-and-swap on the row's `rev`:
 * apply_webhook_event for a webhook event (its writes and its billing_events
 * marker in one transaction), apply_customer_txn for everything else. The
 * callers retry on a conflict, so a webhook's credit grant and a concurrent
 * /credits/consume never overwrite each other.
 */
// The function's one hand-pinned npm package: supabase-js at the version
// pnpm-lock.yaml resolves for the workspace, so a deploy never pulls a newer
// one. app.ts and the tests take the client type from here.
import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2.120.1";
import { hydrateDoc, type ClaimsWriter, type EntitlementDoc, type EntitlementStore } from "./core/types.ts";

export type { SupabaseClient };

export function createServiceClient(): SupabaseClient {
  const url = Deno.env.get("SUPABASE_URL");
  // A project's secret keys by name, or on an older project its one legacy key.
  const secretKeys = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") || "{}") as Record<string, string>;
  const key = secretKeys["default"] ?? Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !key) {
    // Supabase sets them on every deployed function; a local run needs them in the environment.
    throw new Error("[api] SUPABASE_URL or SUPABASE_SECRET_KEYS is not set");
  }
  return createClient(url, key, { auth: { persistSession: false } });
}

interface CustomerRow {
  doc: EntitlementDoc | null;
  /** 0 when the row does not exist yet: the write inserts it. */
  rev: number;
}

export async function readCustomer(supabase: SupabaseClient, uid: string): Promise<CustomerRow> {
  const { data, error } = await supabase.from("customers").select("doc, rev").eq("uid", uid).maybeSingle();
  if (error) throw new Error(`[api] customers read failed: ${error.message}`);
  return data === null ? { doc: null, rev: 0 } : { doc: hydrateDoc(data.doc), rev: data.rev };
}

/** One conditional write. false on a rev conflict: read again and retry. */
export async function applyCustomerTxn(
  supabase: SupabaseClient,
  uid: string,
  expectedRev: number,
  doc: EntitlementDoc,
  ledger?: { id: string; entry: Record<string, unknown> },
): Promise<boolean> {
  const { data, error } = await supabase.rpc("apply_customer_txn", {
    p_uid: uid,
    p_expected_rev: expectedRev,
    p_doc: doc,
    p_ledger_id: ledger?.id ?? null,
    p_ledger: ledger?.entry ?? null,
  });
  if (error) throw new Error(`[api] apply_customer_txn failed: ${error.message}`);
  return data === true;
}

/** How often a compare-and-swap reads again after a conflict before it gives up. */
export const MAX_CAS_RETRIES = 5;

export function createSupabaseEntitlementStore(supabase: SupabaseClient): EntitlementStore {
  return {
    async get(uid) {
      return (await readCustomer(supabase, uid)).doc;
    },
    async applyEvent(eventId, writes) {
      for (let attempt = 0; attempt < MAX_CAS_RETRIES; attempt += 1) {
        const rows = await Promise.all(writes.map(({ uid }) => readCustomer(supabase, uid)));
        const planned = writes.flatMap(({ uid, mutate }, index) => {
          const row = rows[index];
          const next = row === undefined ? null : mutate(row.doc);
          return next === null || row === undefined ? [] : [{ uid, expected_rev: row.rev, doc: next }];
        });
        const { data, error } = await supabase.rpc("apply_webhook_event", {
          p_event_id: eventId,
          p_writes: planned,
        });
        if (error) throw new Error(`[api] apply_webhook_event failed: ${error.message}`);
        if (data === "duplicate") return null;
        if (data === "applied") return planned.map(({ uid, doc }) => ({ uid, doc }));
        // "conflict": a concurrent write moved a rev since the read.
      }
      throw new Error(`[api] webhook event ${eventId} kept conflicting`);
    },
  };
}

export function createSupabaseClaimsWriter(supabase: SupabaseClient): ClaimsWriter {
  return {
    // Into app_metadata, merged over what is there. Supabase puts it in the
    // JWT on the next token refresh.
    async setPaid(uid, paid) {
      const { data, error } = await supabase.auth.admin.getUserById(uid);
      if (error?.status === 404) return; // The account was deleted. Its subscription still sends events.
      if (error) throw new Error(`[api] getUserById failed: ${error.message}`);
      const { error: updateError } = await supabase.auth.admin.updateUserById(uid, {
        app_metadata: { ...data.user.app_metadata, paid },
      });
      if (updateError) throw new Error(`[api] claims update failed: ${updateError.message}`);
    },
  };
}
