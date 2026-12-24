/**
 * The on-page status card: proof that the whole chain works on a real page.
 * The plan streams from storage.local, and the two buttons are the same two
 * actions as the popup's demo card (components/YourFeature.tsx). Each asks
 * the paywall before it runs, so paywall.config.ts decides what happens here
 * too, and a wall raised here renders in this same shadow mount.
 */
import { useState } from "react";
import { Sparkles, X, Zap } from "lucide-react";
import { LockBadge, UsageMeter, usePlan } from "@extensionstart/paywall/react";
import { Badge, Button, useToast } from "@extensionstart/ui";
import { PLAN_CHIPS } from "@/components/account/PlanRow";
import useAuth from "@/hooks/useAuth";
import type { FeatureId } from "@/paywall.config";
import { siteConfig } from "@/site.config";
import { sendMessage } from "@/utils/messaging";

export default function StatusCard() {
  const { user, loading } = useAuth();
  const plan = usePlan();
  const [hidden, setHidden] = useState(false);
  const [busy, setBusy] = useState<FeatureId | null>(null);
  const toast = useToast();

  if (hidden || loading || plan.loading) return null;

  // A running no-card trial is the paid plan for everyone, guests included.
  const signedIn = user !== null && !user.isAnonymous;
  const chip = PLAN_CHIPS[signedIn || plan.source !== "free" ? plan.source : "guest"];

  const runAction = async (feature: FeatureId) => {
    setBusy(feature);
    try {
      // Ask, then work. When access is denied the wall is already up.
      const { allowed } = await sendMessage("access", { feature });
      if (!allowed) return;
      // TODO: your feature's on-page work goes here.
      toast.add({ title: "Done" });
    } catch (error) {
      console.error("The action failed:", error);
      // An update leaves open pages with the old content script, cut off from the extension.
      const updated = browser.runtime?.id === undefined;
      const title = updated ? "The extension was updated. Reload this page." : "Something went wrong. Try again.";
      toast.add({ title, type: "danger" });
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="fixed right-4 bottom-4 z-50 animate-enter motion-reduce:animate-none">
      {/* An elevated card: the card role with a shadow, no edge. 288px fits
          the name beside the widest chip ("Payment issue") and an action
          label beside its lock or credit cost. */}
      <div className="w-72 rounded-xl bg-card p-3 text-foreground shadow-lg">
        <div className="flex items-center gap-2">
          <span className="size-2 shrink-0 rounded-full bg-success-500" aria-hidden="true" />
          <span className="min-w-0 flex-1 truncate text-sm font-medium">{siteConfig.name}</span>
          <Badge variant={chip.variant}>{chip.label}</Badge>
          <Button
            variant="ghost"
            size="icon"
            className="size-8 text-muted-foreground"
            aria-label="Hide status card"
            onClick={() => setHidden(true)}
          >
            <X className="size-5" aria-hidden="true" />
          </Button>
        </div>
        <div className="mt-2.5 flex flex-col gap-2">
          <Button
            variant="outline"
            size="sm"
            shape="square"
            className="relative w-full justify-start overflow-hidden"
            onClick={() => void runAction("your-free-action")}
            disabled={busy === "your-free-action"}
          >
            <Zap className="size-5" aria-hidden="true" />
            Free action
            <UsageMeter feature="your-free-action" className="ml-auto" />
            <LockBadge feature="your-free-action" className="ml-auto" />
          </Button>
          <Button
            variant="outline"
            size="sm"
            shape="square"
            className="relative w-full justify-start overflow-hidden"
            onClick={() => void runAction("premium-demo")}
            disabled={busy === "premium-demo"}
          >
            <Sparkles className="size-5" aria-hidden="true" />
            Try a premium feature
            <UsageMeter feature="premium-demo" className="ml-auto" />
            <LockBadge feature="premium-demo" className="ml-auto" />
          </Button>
        </div>
      </div>
    </div>
  );
}
