/**
 * The payment provider a deploy runs on, read from its settings: one
 * provider per deploy (PAYMENT_PROVIDER, one of PAYMENT_PROVIDERS below;
 * Stripe when unset), its two secrets, and the BILLING_* knobs. Both
 * backends build their adapter here; each reads the secrets its own way and
 * says where its return pages live.
 */
import { createPaddleAdapter } from "./paddle.js"; // module:payments-paddle
import { createPolarAdapter } from "./polar.js"; // module:payments-polar
import { createStripeAdapter } from "./stripe-adapter.js";
import { createStripeGateway } from "./stripe-gateway.js";
import type { BillingAdapter } from "./types.js";

export const PAYMENT_PROVIDERS = [
  "stripe",
  "polar", // module:payments-polar
  "paddle", // module:payments-paddle
] as const;
export type PaymentProvider = (typeof PAYMENT_PROVIDERS)[number];

/** Each provider's two secrets: its API key, then its webhook signing secret. */
export const PROVIDER_SECRETS: Record<PaymentProvider, readonly [key: string, webhook: string]> = {
  stripe: ["STRIPE_SECRET_KEY", "STRIPE_WEBHOOK_SECRET"],
  polar: ["POLAR_ACCESS_TOKEN", "POLAR_WEBHOOK_SECRET"], // module:payments-polar
  paddle: ["PADDLE_API_KEY", "PADDLE_WEBHOOK_SECRET"], // module:payments-paddle
};

/**
 * PAYMENT_PROVIDER as a deploy reads it: unset or blank is Stripe, and a
 * value that names no provider throws, so a typo fails the deploy or the
 * function's start instead of quietly running Stripe.
 */
export function paymentProviderFrom(value: string | undefined): PaymentProvider {
  if (value === undefined || value === "") return "stripe";
  const provider = PAYMENT_PROVIDERS.find((name) => name === value);
  if (provider === undefined) {
    throw new Error(`[billing] unknown PAYMENT_PROVIDER "${value}": use ${PAYMENT_PROVIDERS.join(", ")}`);
  }
  return provider;
}

/**
 * BILLING_TRIAL_DAYS, the trial checkout starts: unset or blank is none (0),
 * else a whole number of days. Anything else throws rather than reach the
 * provider as a trial of 7.5 or NaN days.
 */
export function trialDaysFrom(value: string | undefined): number {
  const days = value?.trim() ?? "";
  if (days === "") return 0;
  if (!/^\d+$/.test(days)) throw new Error(`[billing] BILLING_TRIAL_DAYS "${value}" is not a whole number of days`);
  return Number(days);
}

type Env = (name: string) => string | undefined;

/**
 * The deploy's billing, read when the function starts, so a bad
 * PAYMENT_PROVIDER or BILLING_TRIAL_DAYS stops it there. `createAdapter`
 * runs on the first billing request, when the secrets resolve.
 * @param returnUrl the page a BILLING_*_URL left unset returns to
 */
export function billingFromEnv(env: Env, returnUrl: (page: "success" | "cancel" | "portal") => string) {
  const provider = paymentProviderFrom(env("PAYMENT_PROVIDER"));
  const trialDays = trialDaysFrom(env("BILLING_TRIAL_DAYS"));

  function createAdapter([key, webhookSecret]: readonly [string, string]): BillingAdapter {
    const successUrl = env("BILLING_SUCCESS_URL") ?? returnUrl("success");
    const portalReturnUrl = env("BILLING_PORTAL_RETURN_URL") ?? returnUrl("portal");
    switch (provider) {
      // module:payments-polar:start
      case "polar":
        return createPolarAdapter({
          accessToken: key,
          webhookSecret,
          sandbox: env("POLAR_SANDBOX") === "true",
          successUrl,
          portalReturnUrl,
          trialDays,
        });
      // module:payments-polar:end
      // module:payments-paddle:start
      case "paddle":
        return createPaddleAdapter({
          apiKey: key,
          webhookSecret,
          sandbox: env("PADDLE_SANDBOX") === "true",
          trialDays,
        });
      // module:payments-paddle:end
      case "stripe":
        return createStripeAdapter(createStripeGateway(key, webhookSecret), {
          successUrl,
          cancelUrl: env("BILLING_CANCEL_URL") ?? returnUrl("cancel"),
          portalReturnUrl,
          trialDays,
          automaticTax: env("BILLING_AUTOMATIC_TAX") === "true",
          allowPromotionCodes: env("BILLING_ALLOW_PROMO_CODES") !== "false",
        });
    }
  }

  return { provider, secretNames: PROVIDER_SECRETS[provider], createAdapter };
}
