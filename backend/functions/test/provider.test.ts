import { describe, expect, it } from "vitest";
import { billingFromEnv, paymentProviderFrom, trialDaysFrom } from "../src/billing/provider.js";

describe("paymentProviderFrom (PAYMENT_PROVIDER)", () => {
  it("unset or blank is Stripe, the default", () => {
    expect(paymentProviderFrom(undefined)).toBe("stripe");
    expect(paymentProviderFrom("")).toBe("stripe");
  });

  it.each(["stripe", "polar", "paddle"])("%s selects itself", (name) => {
    expect(paymentProviderFrom(name)).toBe(name);
  });

  it("a typo fails loudly instead of quietly running Stripe", () => {
    for (const typo of ["strpie", "Polar", "paddle ", "lemonsqueezy"]) {
      expect(() => paymentProviderFrom(typo)).toThrow(/unknown PAYMENT_PROVIDER/);
    }
  });
});

describe("trialDaysFrom (BILLING_TRIAL_DAYS)", () => {
  it("unset or blank is no trial; a whole number is that many days", () => {
    expect(trialDaysFrom(undefined)).toBe(0);
    expect(trialDaysFrom(" ")).toBe(0);
    expect(trialDaysFrom("0")).toBe(0);
    expect(trialDaysFrom("14")).toBe(14);
  });

  it("anything else fails instead of reaching the provider", () => {
    for (const value of ["7.5", "-7", "seven", "7d", "NaN", "1e2"]) {
      expect(() => trialDaysFrom(value), value).toThrow(/BILLING_TRIAL_DAYS/);
    }
  });
});

describe("billingFromEnv", () => {
  const env = (values: Record<string, string>) => (name: string) => values[name];
  const returnUrl = (page: string) => `https://project.example/${page}`;

  it("reads the provider and its secret names at start, and fails there on a bad setting", () => {
    expect(billingFromEnv(env({}), returnUrl)).toMatchObject({
      provider: "stripe",
      secretNames: ["STRIPE_SECRET_KEY", "STRIPE_WEBHOOK_SECRET"],
    });
    expect(billingFromEnv(env({ PAYMENT_PROVIDER: "paddle" }), returnUrl).secretNames).toEqual([
      "PADDLE_API_KEY",
      "PADDLE_WEBHOOK_SECRET",
    ]);
    expect(() => billingFromEnv(env({ BILLING_TRIAL_DAYS: "7.5" }), returnUrl)).toThrow(/BILLING_TRIAL_DAYS/);
  });

  it.each(["stripe", "polar", "paddle"])("builds the %s adapter from the two secrets", (provider) => {
    const adapter = billingFromEnv(env({ PAYMENT_PROVIDER: provider }), returnUrl).createAdapter(["key", "secret"]);
    expect(adapter.createCheckout).toBeTypeOf("function");
  });
});
