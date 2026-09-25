// module:backend-supabase
/**
 * Background mirror of the broadcasts table — same single-writer pattern as
 * auth/billing: one watcher here, every surface reads
 * storage.local.broadcasts. Public rows (RLS: read-all), no auth needed.
 * Any Realtime change triggers a refetch of the visible window — the table
 * is tiny by design, and one idiom beats row-merging logic.
 */
import { supabase, supabaseConfigured } from "@/utils/supabase";
import { BROADCASTS_STORAGE_KEY, normalizeBroadcast, type Broadcast } from "@/utils/broadcasts";

interface BroadcastRow {
  id: string;
  message: string;
  level: string;
  link: string | null;
  active_from: number | null;
  active_until: number | null;
  min_version: string | null;
}

async function refetch(): Promise<void> {
  const { data, error } = await supabase
    .from("broadcasts")
    .select("id, message, level, link, active_from, active_until, min_version")
    .order("created_at", { ascending: false })
    .limit(20);
  if (error) {
    // Keep the last mirrored list (offline grace). The extension works fine
    // without broadcasts until the schema is deployed.
    console.warn("Broadcasts fetch failed (run `supabase db push` in backend/):", error.message);
    return;
  }
  const broadcasts = (data as BroadcastRow[])
    .map((row) =>
      normalizeBroadcast(row.id, {
        message: row.message,
        level: row.level,
        link: row.link ?? undefined,
        activeFrom: row.active_from ?? undefined,
        activeUntil: row.active_until ?? undefined,
        minVersion: row.min_version ?? undefined,
      }),
    )
    .filter((b): b is Broadcast => b !== null);
  void browser.storage.local.set({ [BROADCASTS_STORAGE_KEY]: broadcasts });
}

// Placeholder-config guard: no project to read from yet — skip the watcher
// entirely (background/auth.ts logs the one setup notice).
if (supabaseConfigured) {
  supabase
    .channel("broadcasts")
    .on("postgres_changes", { event: "*", schema: "public", table: "broadcasts" }, () => {
      void refetch();
    })
    .subscribe((status) => {
      // Initial load + catch-up on every reconnect after a SW sleep.
      if (status === "SUBSCRIBED") void refetch();
    });
}
