import { useEffect, useState } from "react";
import { Shield } from "lucide-react";
import { planCopy, type CatalogPrice } from "@extensionstart/core-billing";
import { usePrices } from "@extensionstart/core-billing/react";
import { cardTrialDays } from "@extensionstart/paywall";
import { Button, cn, DialogBody, Modal, Skeleton } from "@extensionstart/ui";
import BrandMark from "@/components/BrandMark";
import { useBilling } from "@/hooks/useBilling";
import { paywallConfig } from "@/paywall.config";
import { siteConfig, type PricingPlan } from "@/site.config";
import { sendMessage } from "@/utils/messaging";

interface PlanPickerProps {
  /** Closes the picker: the X and the button under the plans. */
  onClose: () => void;
  /** The heading. A wall passes its own ("Upgrade to Pro", "You're out of credits"); the Account tab's Upgrade keeps the default. */
  title?: string;
  /** The line under the heading: the fact a wall adds (its allowance, a trial). None by default. */
  description?: string | undefined;
  /** The button under the plans; the trial-ended wall says "Continue free". */
  closeLabel?: string;
  /** What the plans must grant: Pro for a Pro or limit wall, credits for a credits wall, anything for Account's Upgrade. */
  offer?: PlanOffer;
}

/** Which plans a picker offers: every plan, the ones that unlock Pro, or the ones that add credits. */
export type PlanOffer = "all" | "pro" | "credits";

/**
 * What the picker knows about amounts: still loading (the cache is being
 * read, or fetched for the first time), ready, or unavailable (the fetch
 * failed and nothing was cached).
 */
type PlanCatalog =
  { status: "loading" } | { status: "ready"; prices: readonly CatalogPrice[] } | { status: "unavailable" };

/**
 * The plans the picker offers. A paid account can only add credit packs:
 * the server refuses a second subscription (409 "already subscribed"), and
 * Lifetime on top of a plan would charge twice. A wall offers what lifts it:
 * a credits wall the plans that add credits (packs, a metered plan), a Pro
 * or limit wall the plans that unlock Pro (a pack does not). Until the
 * catalog says which plans are which, every plan shows.
 */
export function offeredPlans(
  plans: readonly PricingPlan[],
  catalog: PlanCatalog,
  paid: boolean,
  offer: PlanOffer = "all",
): readonly PricingPlan[] {
  if (catalog.status !== "ready" || (!paid && offer === "all")) return plans;
  const isPack = (price: CatalogPrice) => price.interval === null && price.credits !== null;
  const addsCredits = (price: CatalogPrice) => price.credits !== null || price.monthlyCredits !== null;
  return plans.filter((plan) => {
    const price = catalog.prices.find((p) => p.lookupKey === plan.lookupKey);
    if (price === undefined) return false;
    if (paid) return isPack(price);
    return offer === "credits" ? addsCredits(price) : !isPack(price);
  });
}

/**
 * The checkout button's label: the plan's own `cta`, or one derived from the
 * provider's price ("Start 7-day free trial", "Get monthly plan", "Buy 500
 * credits"). `trialDays` is the card trial from paywall.config.ts, for the
 * label only: the server enforces trial-once.
 */
function ctaLabel(
  plan: PricingPlan | undefined,
  price: CatalogPrice | undefined,
  trialUsed: boolean,
  trialDays: number,
): string {
  if (!plan) return "Continue";
  if (plan.cta) return plan.cta;
  if (!price) return "Continue";
  if (price.interval !== null && trialDays > 0 && !trialUsed) return `Start ${trialDays}-day free trial`;
  return planCopy(price).cta;
}

/**
 * The one upgrade dialog. Every paywall a signed-in user meets
 * (PaywallOverlay) and the Account tab's Upgrade open it: the reason on top,
 * the plans under it, checkout one click away, and the same X and "Maybe
 * later" everywhere. Amounts come from the payment provider through the
 * background's price cache (background/prices.ts).
 */
export default function PlanPicker({
  onClose,
  title = "Choose your plan",
  description,
  closeLabel = "Maybe later",
  offer = "all",
}: PlanPickerProps) {
  const { snapshot, paid, isProcessing, error, openCheckout } = useBilling();
  const { loading: pricesLoading, cache } = usePrices();
  const [chosen, setChosen] = useState<string | null>(null);
  // Tells "nothing cached yet, the fetch is on its way" (a skeleton) from
  // "nothing cached and the fetch failed" (a message and a retry).
  const [fetching, setFetching] = useState(true);
  const [retries, setRetries] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setFetching(true);
    const settle = () => {
      if (!cancelled) setFetching(false);
    };
    sendMessage("billingPrices").then(settle, settle);
    return () => {
      cancelled = true;
    };
  }, [retries]);

  const catalog: PlanCatalog =
    cache !== null
      ? { status: "ready", prices: cache.prices }
      : pricesLoading || fetching
        ? { status: "loading" }
        : { status: "unavailable" };
  const prices = catalog.status === "ready" ? catalog.prices : [];
  const plans = offeredPlans(siteConfig.pricing.plans, catalog, paid, offer);
  const selected = plans.find((plan) => plan.lookupKey === chosen) ?? plans[0];
  const selectedPrice = selected ? prices.find((p) => p.lookupKey === selected.lookupKey) : undefined;
  const canBuy = catalog.status === "ready" && selected !== undefined && selectedPrice !== undefined;
  const guarantee = siteConfig.pricing.guarantee;

  return (
    <Modal
      label={title}
      mark={<BrandMark />}
      onClose={onClose}
      closeLabel={closeLabel}
      busy={isProcessing}
      action={
        catalog.status !== "unavailable" && (
          <>
            <Button
              onClick={() => {
                if (selected) void openCheckout(selected.lookupKey);
              }}
              disabled={isProcessing || !canBuy}
            >
              {isProcessing
                ? "Processing..."
                : catalog.status === "loading"
                  ? "Loading prices…"
                  : ctaLabel(selected, selectedPrice, snapshot.trialUsed, cardTrialDays(paywallConfig))}
            </Button>
            {guarantee && (
              <p className="flex items-center justify-center gap-1.5 text-center text-xs text-muted-foreground">
                <Shield className="size-3.5 shrink-0" aria-hidden="true" />
                {guarantee}
              </p>
            )}
          </>
        )
      }
    >
      {description && <DialogBody>{description}</DialogBody>}

      {plans.length === 0 && (
        <p className="mt-4 text-sm text-muted-foreground">
          {paid
            ? "No credit packs are available right now."
            : "No plans configured. Add them in site.config.ts (pricing.plans)."}
        </p>
      )}

      {catalog.status === "unavailable" ? (
        <div className="mt-6 flex flex-col items-center gap-2 text-center">
          <p className="text-sm text-muted-foreground">
            Prices could not be loaded. Check your connection and try again.
          </p>
          <Button variant="ghost" onClick={() => setRetries((n) => n + 1)} disabled={isProcessing}>
            Try again
          </Button>
        </div>
      ) : (
        <div className="mt-6 flex flex-col gap-2" role="radiogroup" aria-label="Plans">
          {plans.map((plan) => {
            const price = prices.find((p) => p.lookupKey === plan.lookupKey);
            const copy = price ? planCopy(price) : null;
            // Loaded, and the provider has nothing purchasable behind this key
            // (archived, or never seeded): say so instead of failing at checkout.
            const unavailable = catalog.status === "ready" && !price;
            const checked = selected?.lookupKey === plan.lookupKey;
            return (
              <label
                key={plan.lookupKey}
                className={cn(
                  "focus-ring relative flex items-center gap-3 rounded-xl border px-4 py-3 transition-colors duration-150 ease-standard",
                  unavailable ? "cursor-not-allowed opacity-38" : "state-layer cursor-pointer",
                  checked ? "border-primary bg-secondary" : "border-border",
                )}
              >
                <input
                  type="radio"
                  name="plan"
                  checked={checked}
                  disabled={unavailable}
                  onChange={() => setChosen(plan.lookupKey)}
                  className="sr-only"
                />
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-medium">{plan.name}</span>
                  <span className="block text-xs text-muted-foreground">
                    {unavailable ? "Not available right now" : (plan.note ?? copy?.note ?? "")}
                  </span>
                </span>
                <span className="text-sm font-medium tabular-nums">
                  {catalog.status === "loading" ? (
                    <>
                      <Skeleton className="h-4 w-14" />
                      <span className="sr-only">Loading price</span>
                    </>
                  ) : copy ? (
                    `${copy.headline}${copy.cadence}`
                  ) : (
                    ""
                  )}
                </span>
              </label>
            );
          })}
        </div>
      )}

      {error && (
        <p role="alert" className="mt-4 text-sm text-destructive">
          {error}
        </p>
      )}
    </Modal>
  );
}
