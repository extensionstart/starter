import { expect, it } from "vitest";
import { billingFromEnv } from "../src/billing/provider.js";

it("a bad PAYMENT_PROVIDER or BILLING_TRIAL_DAYS stops the function at start, never at the first checkout", () => {
  const env = (values: Record<string, string>) => (name: string) => values[name];
  const returnUrl = (page: string) => `https://project.example/${page}`;
  // Unset is Stripe with no trial.
  expect(billingFromEnv(env({}), returnUrl)).toMatchObject({
    provider: "stripe",
    secretNames: ["STRIPE_SECRET_KEY", "STRIPE_WEBHOOK_SECRET"],
  });
  // module:payments-paddle:start
  expect(billingFromEnv(env({ PAYMENT_PROVIDER: "paddle" }), returnUrl).provider).toBe("paddle");
  // module:payments-paddle:end
  // module:payments-polar:start
  expect(billingFromEnv(env({ PAYMENT_PROVIDER: "polar" }), returnUrl).provider).toBe("polar");
  // module:payments-polar:end
  for (const typo of ["strpie", "Stripe", "stripe ", "lemonsqueezy"]) {
    expect(() => billingFromEnv(env({ PAYMENT_PROVIDER: typo }), returnUrl), typo).toThrow(/PAYMENT_PROVIDER/);
  }
  for (const days of ["7.5", "-7", "seven", "7d", "1e2"]) {
    expect(() => billingFromEnv(env({ BILLING_TRIAL_DAYS: days }), returnUrl), days).toThrow(/BILLING_TRIAL_DAYS/);
  }
});
