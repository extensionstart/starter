// module:backend-supabase
/**
 * Mirrors the public `broadcasts` table (row security: anyone reads) into
 * storage.local.broadcasts, where every surface reads it; no auth needed.
 * Any Realtime change refetches the newest 20 rows: the table is tiny, and a
 * refetch is simpler than merging row changes.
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
    // The last mirrored list stays. The rest of the extension works without
    // broadcasts until the schema is deployed.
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

// No watcher until Supabase is configured (auth.ts logs the setup hint).
if (supabaseConfigured) {
  supabase
    .channel("broadcasts")
    .on("postgres_changes", { event: "*", schema: "public", table: "broadcasts" }, () => {
      void refetch();
    })
    .subscribe((status) => {
      // The first load, and a catch-up after every reconnect (a worker start).
      if (status === "SUBSCRIBED") void refetch();
    });
}
