import { useEffect, useState, useSyncExternalStore } from "react";
import { paywallCopy } from "@extensionstart/paywall";
import { Paywall, usePaidPlanName, usePaywall } from "@extensionstart/paywall/react";
import BrandMark from "@/components/BrandMark";
import PlanPicker from "@/components/PlanPicker";
import { useGoogleSignIn } from "@/hooks/useAuth";
import { hubOpenSource } from "@/utils/hub-presence";
import { sendMessage } from "@/utils/messaging";

interface PaywallOverlayProps {
  /**
   * "page" for the content-script mount. A page renders only the walls
   * raised on its own tab or by the engine, and none while a popup or side
   * panel is open (they show the same wall), so the UI is never doubled.
   * The popup and side panel render every wall (a page's wall only while
   * its tab is open). A page's wall can always be
   * closed: the extension never traps someone's web page.
   */
  surface?: "page";
}

/** The tab a content script runs in (asked once); null in extension pages. */
function useTabId(enabled: boolean): number | null {
  const [tabId, setTabId] = useState<number | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    sendMessage("tabId")
      .then((result) => {
        if (!cancelled) setTabId(result.tabId);
      })
      .catch((err) => console.error("Tab id lookup failed:", err));
    return () => {
      cancelled = true;
    };
  }, [enabled]);
  return tabId;
}

/**
 * In a popup or side panel: whether the tab a page's wall was raised on is
 * still open. Undefined (not a page's wall) counts as open; null while the
 * answer is on its way, so a closed tab's wall never flashes up before the
 * background drops it (background/paywall.ts, on hub connect).
 */
function useTabOpen(tabId: number | undefined): boolean | null {
  const [answer, setAnswer] = useState<{ tabId: number; open: boolean } | null>(null);
  useEffect(() => {
    if (tabId === undefined) return;
    let cancelled = false;
    void browser.tabs
      .get(tabId)
      .then(
        () => true,
        () => false,
      )
      .then((open) => {
        if (!cancelled) setAnswer({ tabId, open });
      });
    return () => {
      cancelled = true;
    };
  }, [tabId]);
  if (tabId === undefined) return true;
  return answer?.tabId === tabId ? answer.open : null;
}

/**
 * Renders the active wall (if any) over the current surface. Mounted once
 * per surface (popup, sidepanel, content-script shadow root); the wall
 * itself streams from storage.local and carries where it was raised.
 *
 * One step to checkout, like the demo on extensionstart.com: a paywall
 * opens the plan picker (components/PlanPicker.tsx, the same one the
 * Account tab's Upgrade opens) headed by the wall's reason (pro / limit /
 * credits / prompt, a trial that ended, a card trial on offer). Checkout
 * needs an account, so a signed-out user's wall is the
 * sign-in step first (`Paywall`), and once they sign in the same wall
 * comes back as the plans. The words live in one file,
 * packages/paywall/src/copy.ts.
 */
export default function PaywallOverlay({ surface }: PaywallOverlayProps) {
  const wall = usePaywall();
  const hubOpen = useSyncExternalStore(hubOpenSource.subscribe, hubOpenSource.getSnapshot);
  // Asked only while a tab's wall is up: every page load would otherwise
  // wake the background just to learn its tab id.
  const tabId = useTabId(surface === "page" && wall?.origin?.kind === "tab");
  const tabOpen = useTabOpen(surface !== "page" && wall?.origin?.kind === "tab" ? wall.origin.tabId : undefined);
  const paidPlanName = usePaidPlanName();
  const google = useGoogleSignIn();
  const [signInError, setSignInError] = useState<string | null>(null);

  if (!wall) return null;
  if (surface === "page") {
    if (hubOpen) return null;
    const origin = wall.origin;
    if (origin?.kind === "hub") return null;
    if (origin?.kind === "tab" && origin.tabId !== tabId) return null;
  } else if (tabOpen !== true) {
    return null;
  }

  const dismiss = () => {
    setSignInError(null);
    sendMessage("paywallDismiss").catch((err) => console.error("Paywall dismiss failed:", err));
  };

  if (wall.reason === "signin") {
    return (
      <Paywall
        wall={wall}
        mark={<BrandMark />}
        busy={google.pending}
        error={signInError}
        onSignIn={() => void google.start().then(setSignInError)}
        onDismiss={dismiss}
      />
    );
  }

  const { title, description, dismiss: closeLabel } = paywallCopy(wall, { paidPlanName });
  return <PlanPicker title={title} description={description} closeLabel={closeLabel} onClose={dismiss} />;
}
