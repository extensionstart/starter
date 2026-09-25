import { useSyncExternalStore } from "react";
import { Megaphone, TriangleAlert, X } from "lucide-react";
import { Button, cn } from "@extensionstart/ui";
import { defineStorageView } from "@extensionstart/core-ext";
import {
  BROADCAST_DISMISSALS_KEY,
  BROADCASTS_STORAGE_KEY,
  isBroadcastActive,
  type Broadcast,
  type BroadcastLevel,
} from "@/utils/broadcasts";

// Read through the storage-view idiom (same as user/entitlements/access):
// the background mirrors `broadcasts`; the dismissals are this banner's own,
// written by whichever surface the user dismissed in.
const broadcastsView = defineStorageView<Broadcast[]>(BROADCASTS_STORAGE_KEY, (raw) =>
  Array.isArray(raw) ? (raw as Broadcast[]) : [],
);
const dismissalsView = defineStorageView<string[]>(BROADCAST_DISMISSALS_KEY, (raw) =>
  Array.isArray(raw) ? (raw as string[]) : [],
);

/**
 * Three different hues, so a warning never reads as news: info is neutral
 * (the brand's amber would sit next to the warning's), warning amber, promo
 * green.
 */
const LEVEL_STYLES: Record<BroadcastLevel, string> = {
  info: "bg-muted text-foreground border-border",
  warning: "bg-warning text-warning-foreground border-warning-foreground/20",
  promo: "bg-success text-success-foreground border-success-foreground/20",
};

/**
 * Renders the first active broadcast as a banner. Mount once per surface
 * (popup, side panel). Dismissal is per-message and local: a new broadcast
 * id shows again, a dismissed one never does.
 */
export default function BroadcastBanner() {
  const broadcasts = useSyncExternalStore(broadcastsView.subscribe, broadcastsView.getSnapshot);
  const dismissed = useSyncExternalStore(dismissalsView.subscribe, dismissalsView.getSnapshot);

  const version = browser.runtime.getManifest().version;
  const active = broadcasts.find((b) => isBroadcastActive(b, Date.now(), version, dismissed));
  if (!active) return null;

  const dismiss = () => {
    // The write round-trips through storage.onChanged back into the view.
    void browser.storage.local.set({ [BROADCAST_DISMISSALS_KEY]: [...dismissed, active.id] });
  };

  const Icon = active.level === "warning" ? TriangleAlert : Megaphone;

  return (
    <div
      role="status"
      className={cn("flex items-center gap-3 border-b py-1 ps-4 pe-1 text-sm", LEVEL_STYLES[active.level])}
    >
      <Icon className="size-5 shrink-0" aria-hidden="true" />
      <p className="flex-1 py-1.5">
        {active.message}
        {active.link && (
          <>
            {" "}
            <a href={active.link} target="_blank" rel="noreferrer" className="font-medium underline underline-offset-2">
              Learn more
            </a>
          </>
        )}
      </p>
      <Button
        variant="ghost"
        size="icon"
        aria-label="Dismiss announcement"
        className="size-8 text-current"
        onClick={dismiss}
      >
        <X className="size-5" aria-hidden="true" />
      </Button>
    </div>
  );
}
