/**
 * On-page status card: the shadow-mounted proof that the whole chain works
 * on a real page. Plan state streams from storage.local (the background is
 * the single writer), and the two buttons are the demo card's two actions
 * from the popup and side panel (components/YourFeature.tsx): each asks the
 * paywall engine before it runs, so paywall.config.ts decides what happens
 * here too, whatever the recipe. An allowance counts down in its button, a
 * Pro action carries the lock, a credit action its cost; a wall raised
 * here renders in this same shadow mount, and a signed-out user is asked
 * to sign in first.
 */
import { useState } from "react";
import { Sparkles, X, Zap } from "lucide-react";
import { LockBadge, UsageMeter, usePlan } from "@extensionstart/paywall/react";
import { Badge, Button } from "@extensionstart/ui";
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

  if (hidden || loading || plan.loading) return null;

  // A running no-card trial is the paid plan for everyone, guests included.
  const signedIn = user !== null && !user.isAnonymous;
  const chip = PLAN_CHIPS[signedIn || plan.source !== "free" ? plan.source : "guest"];

  const runAction = async (feature: FeatureId) => {
    setBusy(feature);
    try {
      // Same call as components/YourFeature.tsx: ask, then work. When access
      // is denied the wall (or the sign-in wall) is already up, so stop.
      const { allowed } = await sendMessage("access", { feature });
      if (!allowed) return;
      // TODO: your feature's on-page work goes here.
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
