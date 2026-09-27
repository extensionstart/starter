import { expect, it } from "vitest";
import type { Wall } from "../src/evaluator";
import { paywallCopy } from "../src/copy";

it("paywallCopy takes its numbers from the wall and the paid plan's name from the option, never typed in", () => {
  const limit: Wall = { reason: "limit", feature: "summarize", limit: 10, per: "ever" };
  const pro: Wall = { reason: "pro", feature: "export" };
  const lifetime = paywallCopy(limit).description;
  expect(lifetime).toMatch(/\b10 uses\b/);
  expect(lifetime).toMatch(/\bPro\b/);
  const daily = paywallCopy({ ...limit, limit: 1, per: "day" }).description;
  expect(daily).toMatch(/\b1 use\b/);
  expect(daily).toMatch(/\bday\b/);
  expect(paywallCopy({ ...pro, trialDays: 7 }).description).toMatch(/\b7 days\b/);

  expect(paywallCopy(pro, { paidPlanName: "Ultra" }).title).toMatch(/\bUltra\b/);
  const premium = paywallCopy(limit, { paidPlanName: "Premium" }).description;
  expect(premium).toMatch(/\bPremium\b/);
  expect(premium).not.toMatch(/\bPro\b/);
  expect(paywallCopy({ reason: "trialEnded" }, { paidPlanName: "Plus" }).title).toMatch(/\bPlus\b/);
});
