import { Sparkles, Zap } from "lucide-react";
import { Button, Card, CardContent, CardDescription, CardHeader, CardTitle } from "@extensionstart/ui";
import { LockBadge, UsageMeter } from "@extensionstart/paywall/react"; // module:billing
import { sendMessage } from "@/utils/messaging"; // module:billing

/**
 * ─── Your feature goes here ──────────────────────────────────────────────
 *
 * This card is the starting point for YOUR product. It stays in the tree
 * after the wizard runs. To make it yours:
 *
 *   1. Rename this file (and its import in components/HubPage.tsx).
 *   2. Replace the two buttons below with your real UI — keep the
 *      primitives from @extensionstart/ui and the token color scales.
 *   3. Keep the `sendMessage("access", …)` calls: they are the entire
 *      paywall integration.
 *
 * The 2-file paywall recipe (full walkthrough:
 * https://extensionstart.com/docs/getting-started/first-feature/):
 *
 *   File 1 — paywall.config.ts: list your feature and what it costs
 *       features: { "your-feature-id": "pro" }          // or { free: 5, per: "day" }
 *   File 2 — your call site (this file): ask before running
 *       const { allowed } = await sendMessage("access", { feature: "your-feature-id" });
 *       if (!allowed) return; // the wall is already up — stop
 *
 * That's all. The paywall UI renders automatically: the background
 * publishes the wall to storage.local and <PaywallOverlay> (already
 * mounted in every surface) shows it — with the right copy for the reason,
 * cooldowns, and sign-in chaining handled for you. Inside each control,
 * <UsageMeter> shows what is left of an allowance (or a credit feature's
 * cost) and <LockBadge> marks a locked one,
 * so users see the deal before they click.
 */
export default function YourFeature() {
  /**
   * The CORE action, with a free allowance: paywall.config.ts lists it as
   * { free: 10, per: "ever" }, so 10 uses run and the wall follows the 10th;
   * every click after it raises the wall again (Pro removes the limit). Same
   * call as every other feature: ask, then work. A feature listed as "free"
   * runs every time and the call only counts it, so it can be
   * fire-and-forget (`void sendMessage(…)`).
   */
  const runFreeAction = async () => {
    // module:billing:start
    const { allowed } = await sendMessage("access", { feature: "your-free-action" });
    if (!allowed) return; // allowance spent — the wall is up, stop
    // module:billing:end
    // TODO: your feature's real work goes here.
    console.log("free action ran");
  };

  /**
   * A PRO action. Ask the engine BEFORE doing the work: `allowed` means
   * proceed (the user is Pro, on a trial, or the id is free). Otherwise the
   * wall is already rendering — just return. "premium-demo" is listed as
   * "pro" in paywall.config.ts, so this works out of the box.
   *
   * A LIMITED feature ({ free: 5, per: "day" }) uses the exact same call:
   * the verdict carries `remaining` and `resetsAt`, and <UsageMeter
   * feature="…" /> shows "3 of 5 left today" without extra code.
   * A CREDIT feature ({ credits: 1 }) too: the engine consumes server-side
   * first and walls at zero (guide: /guides/billing-credits/).
   */
  const runPremiumAction = async () => {
    // module:billing:start
    const { allowed } = await sendMessage("access", { feature: "premium-demo" });
    if (!allowed) return; // paywall (or sign-in) wall is up — stop
    // module:billing:end
    // TODO: your premium feature's real work goes here.
    console.log("premium action ran");
  };

  return (
    <div className="px-4 py-3">
      <Card>
        <CardHeader>
          <CardTitle>Your feature goes here</CardTitle>
          <CardDescription>
            Replace this card with your product. See the comments in{" "}
            <code className="font-mono">components/YourFeature.tsx</code>.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-2">
          {/* M3 Expressive's square shape: the inline usage line runs along a straight bottom edge. */}
          <Button
            variant="outline"
            shape="square"
            className="relative w-full justify-start overflow-hidden"
            onClick={() => void runFreeAction()}
          >
            <Zap className="size-5" aria-hidden="true" />
            Free action
            <UsageMeter feature="your-free-action" className="ml-auto" /> {/* module:billing */}
            <LockBadge feature="your-free-action" className="ml-auto" /> {/* module:billing */}
          </Button>
          <Button
            variant="outline"
            shape="square"
            className="relative w-full justify-start overflow-hidden"
            onClick={() => void runPremiumAction()}
          >
            <Sparkles className="size-5" aria-hidden="true" />
            Try a premium feature
            <UsageMeter feature="premium-demo" className="ml-auto" /> {/* module:billing */}
            <LockBadge feature="premium-demo" className="ml-auto" /> {/* module:billing */}
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}
