import { describe, expect, it } from "vitest";
import { parseUninstallFeedback } from "../src/uninstall-feedback.js";

describe("parseUninstallFeedback", () => {
  it("returns null for junk bodies", () => {
    expect(parseUninstallFeedback(undefined)).toBeNull();
    expect(parseUninstallFeedback(null)).toBeNull();
    expect(parseUninstallFeedback({})).toBeNull();
    expect(parseUninstallFeedback({ reason: "" })).toBeNull();
    expect(parseUninstallFeedback({ reason: 42 })).toBeNull();
  });

  it("parses a full submission", () => {
    expect(
      parseUninstallFeedback({
        reason: "missing-feature",
        details: "No PDF export",
        version: "1.2.0",
        browser: "chrome",
        plan: "trial",
        daysInstalled: 12,
      }),
    ).toEqual({
      reason: "missing-feature",
      details: "No PDF export",
      version: "1.2.0",
      browser: "chrome",
      plan: "trial",
      daysInstalled: 12,
    });
  });

  it("defaults optional fields", () => {
    expect(parseUninstallFeedback({ reason: "other" })).toEqual({
      reason: "other",
      details: null,
      version: "unknown",
      browser: "unknown",
      plan: "unknown",
      daysInstalled: -1,
    });
  });

  it("caps field lengths and day counts", () => {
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

  it("rejects negative or fractional day counts", () => {
    expect(parseUninstallFeedback({ reason: "x", daysInstalled: -5 })?.daysInstalled).toBe(-1);
    expect(parseUninstallFeedback({ reason: "x", daysInstalled: 1.5 })?.daysInstalled).toBe(-1);
  });
});
