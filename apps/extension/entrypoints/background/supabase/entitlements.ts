// module:backend-supabase
/**
 * The Supabase half of ../entitlements.ts: one Realtime channel on the
 * user's customers row (row security scopes it to their own), which only
 * the billing webhook writes. Every (re)subscribe fetches the row, so state
 * written while the worker slept lands on wake; while it is awake, webhook
 * writes stream in live.
 */
import { normalizeSnapshot, type EntitlementSnapshot } from "@extensionstart/core-billing";
import { supabase } from "@/utils/supabase";

export function watchEntitlements(uid: string, onChange: (snapshot: EntitlementSnapshot) => void): () => void {
  let cancelled = false;
  const emit = (doc: unknown) => {
    if (!cancelled) onChange(normalizeSnapshot(doc));
  };

  const fetchOnce = async () => {
    const { data, error } = await supabase.from("customers").select("doc").eq("uid", uid).maybeSingle();
    // Keep serving the last-known snapshot. A lasting error here means the
    // schema or row security deploy is wrong.
    if (error) console.error("Entitlements fetch error:", error.message);
    else emit(data?.doc);
  };

  const channel = supabase
    .channel(`customers-${uid}`)
    .on(
      "postgres_changes",
      { event: "*", schema: "public", table: "customers", filter: `uid=eq.${uid}` },
      // A DELETE carries no row: back to free.
      (payload) => emit((payload.new as { doc?: unknown } | null)?.doc),
    )
    .subscribe((status) => {
      if (status === "SUBSCRIBED") void fetchOnce();
      if (status === "CHANNEL_ERROR") console.error("Entitlements channel error (will retry)");
    });

  return () => {
    cancelled = true;
    void supabase.removeChannel(channel);
  };
}
