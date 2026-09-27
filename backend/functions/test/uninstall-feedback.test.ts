import { expect, it } from "vitest";
import { parseUninstallFeedback } from "../src/uninstall-feedback.js";

it("the public uninstall survey takes a reason, and caps every field it stores", () => {
  for (const junk of [undefined, null, {}, { reason: "" }, { reason: 42 }]) {
    expect(parseUninstallFeedback(junk)).toBeNull();
  }
  const parsed = parseUninstallFeedback({
    reason: "r".repeat(500),
    details: "d".repeat(5000),
    version: "v".repeat(100),
    browser: "b".repeat(100),
    plan: "p".repeat(100),
    daysInstalled: 99_999_999,
  });
  expect(parsed?.reason).toHaveLength(64);
  expect(parsed?.details).toHaveLength(2000);
  expect(parsed?.version).toHaveLength(32);
  expect(parsed?.browser).toHaveLength(16);
  expect(parsed?.plan).toHaveLength(16);
  expect(parsed?.daysInstalled).toBe(10_000);
});
