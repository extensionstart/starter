import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";
import { describe, expect, it } from "vitest";
import {
  cardTrialDays,
  checkPlans,
  checkReturnUrls,
  checkTrialDays,
  extensionFirebaseUnset,
  missingWebhookEvents,
} from "../scripts/doctor-checks.mjs";

const ENV_EXAMPLE = fileURLToPath(new URL("../.env.example", import.meta.url));

describe("cardTrialDays (paywall.config.ts)", () => {
  it.each([
    ["trial: false,", 0],
    ["trial: { days: 14 },", 0], // no-card: runs on the device from install
    ["trial: { days: 14, notice: 3 },", 0],
    ["trial: { days: 7, card: true },", 7],
    ["trial: { card: true, days: 30, notice: 2 },", 30],
    ["trial: { days: 7, card: false },", 0],
  ])("%s → %d", (line, days) => {
    expect(cardTrialDays(`export const paywallConfig = {\n  ${line}\n};`)).toBe(days);
  });

  it("ignores trial examples in comments", () => {
    const source = [
      "/** { days: 7, card: true } starts it at checkout */",
      "// trial: { days: 7, card: true },",
      "export const paywallConfig = { trial: false };",
    ].join("\n");
    expect(cardTrialDays(source)).toBe(0);
  });
});

describe("checkTrialDays", () => {
  const noTrial = "export const paywallConfig = { trial: false };";
  const cardTrial = "export const paywallConfig = { trial: { days: 7, card: true } };";

  it("flags a server trial the paywall never offers", () => {
    const result = checkTrialDays({ BILLING_TRIAL_DAYS: "7" }, noTrial, "stripe");
    expect(result).toMatchObject({ ok: false, hint: expect.stringContaining("BILLING_TRIAL_DAYS=0") });
  });

  it("flags an offered trial the server does not start", () => {
    for (const env of [{}, { BILLING_TRIAL_DAYS: "0" }, { BILLING_TRIAL_DAYS: "14" }]) {
      expect(checkTrialDays(env, cardTrial, "stripe")).toMatchObject({
        ok: false,
        hint: expect.stringContaining("BILLING_TRIAL_DAYS=7"),
      });
    }
  });

  it("passes when both say the same, including no trial at all", () => {
    expect(checkTrialDays({ BILLING_TRIAL_DAYS: "7" }, cardTrial, "stripe").ok).toBe(true);
    expect(checkTrialDays({}, noTrial, "stripe").ok).toBe(true);
  });

  it("flags a value that is not a whole number of days, which stops the deploy", () => {
    for (const value of ["7.5", "seven", "-1"]) {
      expect(checkTrialDays({ BILLING_TRIAL_DAYS: value }, cardTrial, "stripe")).toMatchObject({
        ok: false,
        message: expect.stringContaining(value),
        hint: expect.stringContaining("BILLING_TRIAL_DAYS=7"),
      });
    }
  });

  it("points a provider other than Stripe at the product config too", () => {
    const result = checkTrialDays({ BILLING_TRIAL_DAYS: "7" }, noTrial, "acme-pay");
    expect(result).toMatchObject({ ok: false, hint: expect.stringContaining("acme-pay dashboard") });
  });

  it("the shipped .env.example starts no trial: a clone gets one only by offering it", () => {
    const env = parseEnv(readFileSync(ENV_EXAMPLE, "utf8"));
    expect(checkTrialDays(env, noTrial, "stripe").ok).toBe(true);
  });
});

describe("checkReturnUrls", () => {
  it("unset is valid: the function falls back to the project's Hosting pages", () => {
    expect(checkReturnUrls({}, "stripe", "my-proj")).toEqual(
      ["success", "cancel", "portal"].map((page) => ({
        ok: true,
        message: expect.stringContaining(`https://my-proj.firebaseapp.com/${page}`),
      })),
    );
  });

  it("flags the .env.example placeholder and non-URLs, with the extensionless fallback as the fix", () => {
    const [success, cancel] = checkReturnUrls(
      { BILLING_SUCCESS_URL: "https://<your-project-id>.firebaseapp.com/success", BILLING_CANCEL_URL: "cancel" },
      "stripe",
      "my-proj",
    );
    expect(success).toMatchObject({
      ok: false,
      hint: expect.stringContaining("https://my-proj.firebaseapp.com/success"),
    });
    expect(success).not.toMatchObject({ hint: expect.stringContaining(".html") });
    expect(cancel).toMatchObject({ ok: false });
  });

  it("flags example.com but not a real domain that merely contains it", () => {
    const [placeholder] = checkReturnUrls({ BILLING_SUCCESS_URL: "https://example.com/thanks" }, "stripe", null);
    const [real] = checkReturnUrls({ BILLING_SUCCESS_URL: "https://myexample.com/thanks" }, "stripe", null);
    expect(placeholder?.ok).toBe(false);
    expect(real).toEqual({ ok: true, message: expect.stringContaining("BILLING_SUCCESS_URL") });
  });

  it("checks only what the provider reads", () => {
    const names = (provider: string) => checkReturnUrls({}, provider, "p").map((c) => c.message.split(" ")[0]);
    expect(names("stripe")).toEqual(["BILLING_SUCCESS_URL", "BILLING_CANCEL_URL", "BILLING_PORTAL_RETURN_URL"]);
    expect(names("polar")).toEqual(["BILLING_SUCCESS_URL", "BILLING_PORTAL_RETURN_URL"]); // module:payments-polar
    expect(checkReturnUrls({ BILLING_SUCCESS_URL: "nope" }, "paddle", "p")).toEqual([]); // module:payments-paddle
  });
});

describe("extensionFirebaseUnset", () => {
  const placeholder = 'const firebaseConfig = {\n  apiKey: "PASTE_YOUR_FIREBASE_API_KEY",\n};';
  const pasted = 'const firebaseConfig = {\n  apiKey: "AIzaSyExample",\n};';

  it("reports the shipped PASTE_ placeholder", () => {
    expect(extensionFirebaseUnset(placeholder, {})).toBe(true);
    expect(extensionFirebaseUnset(pasted, {})).toBe(false);
  });

  it("honors the WXT_FIREBASE_API_KEY override the extension reads first", () => {
    expect(extensionFirebaseUnset(placeholder, { WXT_FIREBASE_API_KEY: "AIzaSyFromEnv" })).toBe(false);
  });

  it("stays quiet about a file it cannot read", () => {
    expect(extensionFirebaseUnset("export const config = loadConfig();", {})).toBe(false);
  });
});

describe("missingWebhookEvents", () => {
  const required = ["checkout.session.completed", "invoice.paid"];

  it("lists the handled events an endpoint does not send", () => {
    expect(missingWebhookEvents(["checkout.session.completed"], required)).toEqual(["invoice.paid"]);
    expect(missingWebhookEvents(required, required)).toEqual([]);
  });

  it("an endpoint on every event misses nothing", () => {
    expect(missingWebhookEvents(["*"], required)).toEqual([]);
  });
});

describe("checkPlans (GET /billing/prices)", () => {
  const price = (lookupKey: string, credits: number | null = null) => ({ lookupKey, credits, monthlyCredits: null });

  it("passes the plans on sale and names the seed for one nothing sells", () => {
    const [monthly, yearly] = checkPlans(["premium_monthly", "premium_yearly"], [price("premium_monthly")], "stripe");
    expect(monthly).toMatchObject({ ok: true, message: expect.stringContaining("premium_monthly") });
    expect(yearly).toMatchObject({
      ok: false,
      message: expect.stringContaining("premium_yearly"),
      hint: expect.stringContaining("pnpm seed:stripe"),
    });
    // module:payments-polar:start
    expect(checkPlans(["premium_yearly"], [], "polar")[0]).toMatchObject({
      hint: expect.stringContaining("pnpm seed:polar"),
    });
    // module:payments-polar:end
    // module:payments-paddle:start
    expect(checkPlans(["premium_yearly"], [], "paddle")[0]).toMatchObject({
      hint: expect.stringContaining("pnpm seed:paddle"),
    });
    // module:payments-paddle:end
  });

  it("flags a credits plan that carries no credit amount", () => {
    const [bare, pack] = checkPlans(
      ["credits_pack_small", "credits_pack_large"],
      [price("credits_pack_small"), price("credits_pack_large", 500)],
      "stripe",
    );
    expect(bare).toMatchObject({ ok: false, hint: expect.stringContaining("pnpm seed:stripe") });
    expect(pack?.ok).toBe(true);
  });
});
