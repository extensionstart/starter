/**
 * The paywall engine for the whole extension. The decision lives in
 * paywall.config.ts; this module feeds it the user's identity (the auth and
 * entitlement snapshots other modules keep in storage.local) and is the
 * single writer of two keys every surface reads: `access` (plan, trial,
 * per-feature state) and `paywall` (the active wall). Auth or entitlement
 * changes recompute both, so a wall clears itself the moment the user signs
 * in or pays. Every access is also mirrored to the server (usage-events.ts).
 */
import {
  definePaywall,
  ACCESS_STORAGE_KEY,
  PAYWALL_STORAGE_KEY,
  type Wall,
  type WallOrigin,
} from "@extensionstart/paywall";
import { ENTITLEMENTS_STORAGE_KEY, normalizeSnapshot } from "@extensionstart/core-billing";
import { consumeFeatureCredits } from "./billing";
import { paywallConfig } from "@/paywall.config";
import { HUB_OPEN_KEY, HUB_PAGES, HUB_PORT } from "@/utils/hub-presence";
import { onMessage } from "@/utils/messaging";
import { enqueueUsageEvent, USAGE_EVENT_QUEUE_KEY } from "./usage-events";

// With WXT_PREMIUM off nothing is gated: every feature runs free and no wall
// fires, matching the hidden pricing UI.
const PREMIUM_ENABLED = import.meta.env.WXT_PREMIUM === "true";

const paywall = definePaywall(paywallConfig, {
  enabled: PREMIUM_ENABLED,
  async getIdentity() {
    const stored = await browser.storage.local.get(["user", ENTITLEMENTS_STORAGE_KEY]);
    const user = stored["user"] as { isAnonymous?: boolean } | undefined;
    const snapshot = normalizeSnapshot(stored[ENTITLEMENTS_STORAGE_KEY]);
    return {
      // A guest counts as signed out: the sign-in wall exists to convert
      // them, and linking keeps their uid.
      signedIn: user != null && user.isAnonymous !== true,
      paid: snapshot.paid,
      credits: snapshot.creditsRemaining,
      creditsAllowance: snapshot.creditsAllowance,
      // The server's trial-once flag: walls stop offering a used card trial.
      trialUsed: snapshot.trialUsed,
    };
  },
  consumeCredits: consumeFeatureCredits,
});

async function publishAccess(): Promise<void> {
  await browser.storage.local.set({ [ACCESS_STORAGE_KEY]: await paywall.snapshot() });
}

async function publishWall(wall: Wall | null): Promise<void> {
  if (wall) await browser.storage.local.set({ [PAYWALL_STORAGE_KEY]: wall });
  else await browser.storage.local.remove(PAYWALL_STORAGE_KEY);
}

async function currentWall(): Promise<Wall | null> {
  const stored = await browser.storage.local.get(PAYWALL_STORAGE_KEY);
  return (stored[PAYWALL_STORAGE_KEY] as Wall | undefined) ?? null;
}

/** A published wall carries where it was raised (see WallOrigin). */
function stamp(wall: Wall | null, origin: WallOrigin): Wall | null {
  return wall ? { ...wall, origin } : null;
}

/** The sender of an `access` or `paywallOpen` message: a content script's tab, or an extension page. */
function originOf(sender: { tab?: { id?: number | undefined } | undefined; url?: string | undefined }): WallOrigin {
  if (sender.url?.startsWith(browser.runtime.getURL("/"))) return { kind: "hub" };
  return sender.tab?.id !== undefined ? { kind: "tab", tabId: sender.tab.id } : { kind: "hub" };
}

// Hub presence: this module is the single writer of `storage.local.hubOpen`,
// which keeps walls off web pages while a popup or side panel shows the same
// wall. Each hub connects a port when it opens (utils/hub-presence.ts), and
// the port closes with it. A stopped Chromium worker loses its ports, and a
// side panel does not reconnect (Chrome reports its close through
// sidePanel.onClosed), so an MV3 build asks the browser which hub pages are
// open. Firefox's background page never stops, so there the ports suffice.
type Port = ReturnType<typeof browser.runtime.connect>;
/** The fields of runtime.getContexts() entries that tell a closing hub apart. */
type HubContext = { contextType: string; documentId?: string | undefined; windowId: number };
const hubPorts = new Set<Port>();

async function hubStillOpen(closing: (context: HubContext) => boolean): Promise<boolean> {
  if (import.meta.env.MANIFEST_VERSION !== 3) return hubPorts.size > 0;
  const documentUrls = HUB_PAGES.map((path) => new URL(path, browser.runtime.getURL("/")).href);
  const contexts = await browser.runtime.getContexts({ documentUrls });
  return contexts.some((context) => !closing(context));
}

// One update at a time, so the last one to start is the one stored.
let hubUpdate = Promise.resolve();
function publishHubOpen(closing?: (context: HubContext) => boolean): Promise<void> {
  hubUpdate = hubUpdate
    .then(async () => {
      const open = await hubStillOpen(closing ?? (() => false));
      await browser.storage.local.set({ [HUB_OPEN_KEY]: open });
      // Closing the last popup or side panel is "Maybe later" for the wall
      // it showed, which would otherwise greet the next open with no click
      // behind it. Dismissing (not just clearing) starts the prompt's
      // cooldown and spends the one-time trial-ended wall. A page's wall
      // stays with its tab (see onConnect below).
      if (closing && !open) await dismissWallIf((origin) => origin?.kind !== "tab");
    })
    .catch((error: unknown) => console.error("[paywall] hub presence update failed:", error));
  return hubUpdate;
}

async function dismissWallIf(
  raisedHere: (origin: WallOrigin | undefined) => boolean | Promise<boolean>,
): Promise<void> {
  const wall = await currentWall();
  if (!wall || !(await raisedHere(wall.origin))) return;
  await paywall.dismiss(wall);
  await publishWall(null);
}

/** True for a page's wall whose tab is closed. Tab ids are not reused within a browser session. */
async function tabClosed(origin: WallOrigin | undefined): Promise<boolean> {
  if (origin?.kind !== "tab") return false;
  return browser.tabs.get(origin.tabId).then(
    () => false,
    () => true,
  );
}

browser.runtime.onConnect.addListener((port) => {
  if (port.name !== HUB_PORT) return;
  hubPorts.add(port);
  void publishHubOpen();
  // A page's wall leaves with its tab. It is dropped when a hub opens (the
  // one place it could linger) rather than on tabs.onRemoved, which would
  // start the worker for every tab the user closes. PaywallOverlay hides it
  // meanwhile, and a browser start replaces the wall anyway.
  void dismissWallIf(tabClosed);
  // Fresh counts for the opening hub, even when no access ran since a limit
  // reset at midnight or a trial ended.
  void publishAccess();
  const documentId = port.sender?.documentId;
  port.onDisconnect.addListener(() => {
    hubPorts.delete(port);
    void publishHubOpen((context) => documentId !== undefined && context.documentId === documentId);
  });
});
// module:sidepanel:start
// A side panel closed while the worker was stopped (Chrome 142 and later).
browser.sidePanel?.onClosed?.addListener(({ windowId }) => {
  void publishHubOpen((context) => context.contextType === "SIDE_PANEL" && context.windowId === windowId);
});
// module:sidepanel:end
// A worker start counts the popups and side panels already open.
void publishHubOpen();

// The access snapshot exists from the first worker start, before any surface asks.
void paywall.ready.then(publishAccess);

// Auth or entitlement changes can satisfy the published wall (the user
// signed in, paid, or topped up credits): recompute access and keep the wall
// only if it still applies.
browser.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return;
  if (!("user" in changes) && !(ENTITLEMENTS_STORAGE_KEY in changes)) return;
  void (async () => {
    await publishAccess();
    const wall = await currentWall();
    if (wall) await publishWall(stamp(await paywall.revalidate(wall), wall.origin ?? { kind: "engine" }));
  })();
});

// Every browser start re-evaluates the prompt: day thresholds and trial ends
// pass while the browser is closed.
const onSession = () =>
  void (async () => {
    await publishWall(stamp(await paywall.sessionStart(), { kind: "engine" }));
    await publishAccess();
    void enqueueUsageEvent({ type: "session", name: "start" });
  })();
browser.runtime.onStartup.addListener(onSession);
browser.runtime.onInstalled.addListener(({ reason }) => {
  if (reason === "install") onSession();
});

onMessage("access", async ({ feature }, sender) => {
  const { verdict, wall } = await paywall.access(feature);
  void enqueueUsageEvent({ type: "feature", name: feature });
  if (wall) await publishWall(stamp(wall, originOf(sender)));
  await publishAccess();
  return verdict;
});

onMessage("paywallOpen", async (_data, sender) => {
  await publishWall(stamp(await paywall.open(), originOf(sender)));
});

onMessage("paywallDismiss", async () => {
  const wall = await currentWall();
  if (wall) await paywall.dismiss(wall);
  await publishWall(null);
});

// A content script asks which tab it runs in, to render only the walls
// raised there. Extension pages get null.
onMessage("tabId", async (_data, sender) => ({ tabId: sender.tab?.id ?? null }));

// The Settings tab's dev tools: reset the local paywall state (counters,
// dismissals, the active wall). The server's usage record is left alone.
onMessage("paywallReset", async () => {
  await paywall.reset();
  await browser.storage.local.remove([PAYWALL_STORAGE_KEY, USAGE_EVENT_QUEUE_KEY]);
  await publishAccess();
});
