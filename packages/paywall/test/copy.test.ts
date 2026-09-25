import { describe, expect, it } from "vitest";
import type { Wall } from "../src/evaluator";
import { paywallCopy } from "../src/copy";

const limit: Wall = {
  reason: "limit",
  feature: "summarize",
  limit: 10,
  per: "ever",
};
const pro: Wall = { reason: "pro", feature: "export" };

describe("paywallCopy", () => {
  it("reads the numbers from the wall and names what it counts", () => {
    const lifetime = paywallCopy(limit).description;
    expect(lifetime).toMatch(/\b10 uses\b/);
    expect(lifetime).toMatch(/\bPro\b/);
    const daily = paywallCopy({ ...limit, limit: 1, per: "day" }).description;
    expect(daily).toMatch(/\b1 use\b/);
    expect(daily).toMatch(/\bday\b/);
    expect(paywallCopy({ ...pro, trialDays: 7 }).description).toMatch(/\b7 days\b/);
  });

  it("every wall that leads to the paid plan has one title; credits and sign-in keep theirs", () => {
    const upgrade = [
      pro,
      limit,
      { ...pro, trialDays: 7 },
      { reason: "prompt" },
      { reason: "trialEnded" },
      { reason: "prompt", trialDays: 7 },
    ] satisfies Wall[];
    const titles = new Set(upgrade.map((wall) => paywallCopy(wall).title));
    expect(titles.size).toBe(1);
    const [title] = titles;
    expect(paywallCopy({ reason: "credits", feature: "ai" }).title).not.toBe(title);
    expect(paywallCopy({ reason: "signin" }).title).not.toBe(title);
    // The trial that ended keeps its own way out.
    expect(paywallCopy({ reason: "trialEnded" }).dismiss).not.toBe(paywallCopy(pro).dismiss);
  });

  it("names the paid plan from the option", () => {
    expect(paywallCopy(pro).title).toMatch(/\bPro\b/);
    expect(paywallCopy(pro, { paidPlanName: "Ultra" }).title).toMatch(/\bUltra\b/);
    const premium = paywallCopy(limit, { paidPlanName: "Premium" }).description;
    expect(premium).toMatch(/\bPremium\b/);
    expect(premium).not.toMatch(/\bPro\b/);
    expect(paywallCopy({ reason: "trialEnded" }, { paidPlanName: "Plus" }).title).toMatch(/\bPlus\b/);
  });
});
