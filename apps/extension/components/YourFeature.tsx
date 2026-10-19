import { Zap } from "lucide-react";
import { Sparkles } from "lucide-react"; // module:billing
import { Button, Card, CardContent, CardDescription, CardHeader, CardTitle, useToast } from "@extensionstart/ui";
import { LockBadge, UsageMeter } from "@extensionstart/paywall/react"; // module:billing
import { sendMessage } from "@/utils/messaging"; // module:billing

/**
 * Your product starts here. This card stays after the setup wizard runs. To
 * make it yours, rename the file (with its import in components/HubPage.tsx
 * and every module.json that lists it: `grep -rl YourFeature --include=module.json .`)
 * and replace the buttons with your UI, built from the @extensionstart/ui
 * primitives and the color roles (bg-background, text-foreground, ...).
 */
// module:billing:start
// Making a feature paid takes two files. Walkthrough:
// https://extensionstart.com/docs/getting-started/first-feature/
//
//   1. paywall.config.ts says what the feature costs:
//        features: { "your-feature-id": "pro" }   // or { free: 5, per: "day" }, { credits: 1 }
//   2. Your code asks before it does the work:
//        const { allowed } = await sendMessage("access", { feature: "your-feature-id" });
//        if (!allowed) return; // the wall is already up
//
// The wall then renders itself on every surface. Inside a button,
// <UsageMeter> shows what is left and <LockBadge> marks a paid feature, so
// people see the deal before they click. Keep the `access` calls when you
// replace the buttons: they are the whole paywall integration.
// module:billing:end
export default function YourFeature() {
  const toast = useToast();
  // Runs a click's action. A failure (the background unreachable, or an error
  // in your own code) shows a snackbar instead of failing silently.
  const run = (action: () => Promise<void>) => () => {
    action().catch((error: unknown) => {
      console.error("The action failed:", error);
      toast.add({ title: "Something went wrong. Try again.", type: "danger" });
    });
  };

  // module:billing:start
  // Both buttons make the same call. What each one costs lives in
  // paywall.config.ts under its feature id, so a new recipe never touches
  // this file. For a feature listed as "free" the call only counts the use,
  // so you can send it without waiting for the answer.
  // module:billing:end
  const runFreeAction = async () => {
    // module:billing:start
    const { allowed } = await sendMessage("access", { feature: "your-free-action" });
    if (!allowed) return; // the free uses are spent and the wall is up
    // module:billing:end
    // TODO: your feature's real work goes here. A snackbar says it is done;
    // a wall that follows the last free use opens over it.
    toast.add({ title: "Free action ran" });
  };

  // module:billing:start
  const runPremiumAction = async () => {
    const { allowed } = await sendMessage("access", { feature: "premium-demo" });
    if (!allowed) return; // the paywall (or the sign-in step) is up
    // TODO: your premium feature's real work goes here.
    toast.add({ title: "Premium action ran" });
  };
  // module:billing:end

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
            onClick={run(runFreeAction)}
          >
            <Zap className="size-5" aria-hidden="true" />
            Free action
            <UsageMeter feature="your-free-action" className="ml-auto" /> {/* module:billing */}
            <LockBadge feature="your-free-action" className="ml-auto" /> {/* module:billing */}
          </Button>
          {/* module:billing:start */}
          <Button
            variant="outline"
            shape="square"
            className="relative w-full justify-start overflow-hidden"
            onClick={run(runPremiumAction)}
          >
            <Sparkles className="size-5" aria-hidden="true" />
            Try a premium feature
            <UsageMeter feature="premium-demo" className="ml-auto" />
            <LockBadge feature="premium-demo" className="ml-auto" />
          </Button>
          {/* module:billing:end */}
        </CardContent>
      </Card>
    </div>
  );
}
