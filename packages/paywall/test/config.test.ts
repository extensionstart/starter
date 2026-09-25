import { describe, expect, it } from "vitest";
import { parseDuration, resolveConfig } from "../src/config";

describe("resolveConfig", () => {
  it("normalizes every feature rule shape", () => {
    const resolved = resolveConfig({
      features: {
        highlight: "free",
        summarize: { free: 5, per: "day" },
        export: "pro",
        sync: { pro: true, signin: true },
        image: { credits: 5 },
      },
    });
    expect(resolved.features["highlight"]).toMatchObject({ kind: "free" });
    expect(resolved.features["summarize"]).toMatchObject({ kind: "limited", limit: 5, per: "day" });
    expect(resolved.features["export"]).toMatchObject({ kind: "pro" });
    expect(resolved.features["sync"]).toMatchObject({ kind: "pro", signin: true });
    expect(resolved.features["image"]).toMatchObject({ kind: "credits", credits: 5 });
    expect(resolved.trial).toBeNull();
    expect(resolved.prompt).toBeNull();
  });

  it("resolves trial and prompt with defaults", () => {
    const resolved = resolveConfig({
      features: { a: "free" },
      trial: { days: 14 },
      prompt: { after: { actions: 10 } },
    });
    expect(resolved.trial).toEqual({ days: 14, card: false, notice: 3 });
    expect(resolved.prompt).toEqual({ afterActions: 10, afterDays: null, cooldownMs: 86_400_000 });
  });

  it('"first-run" is a prompt with zero thresholds', () => {
    const resolved = resolveConfig({ features: { a: "free" }, prompt: "first-run" });
    expect(resolved.prompt).toMatchObject({ afterActions: 0, afterDays: 0 });
  });

  it("refuses a product with no free path unless paidOnly", () => {
    expect(() => resolveConfig({ features: { a: "pro" } })).toThrow(/paidOnly/);
    expect(resolveConfig({ features: { a: "pro" }, paidOnly: true }).paidOnly).toBe(true);
  });

  it("validates numbers and periods", () => {
    expect(() => resolveConfig({ features: { a: { free: 0, per: "day" } } })).toThrow(/positive/);
    expect(() => resolveConfig({ features: { a: { free: 3, per: "year" as unknown as "day" } } })).toThrow(
      /per must be/,
    );
    expect(() => resolveConfig({ features: {} })).toThrow(/at least one/);
    expect(() => resolveConfig({ features: { a: "free" }, trial: { days: 0 } })).toThrow(/trial.days/);
    expect(() => resolveConfig({ features: { a: "free" }, trial: { days: 7, notice: 8 } })).toThrow(/notice/);
    expect(() => resolveConfig({ features: { a: "free" }, prompt: { after: {} } })).toThrow(/prompt.after/);
  });

  it("parses durations", () => {
    expect(parseDuration("30m")).toBe(1_800_000);
    expect(parseDuration("12h")).toBe(43_200_000);
    expect(parseDuration("7d")).toBe(7 * 86_400_000);
    expect(() => parseDuration("1w")).toThrow(/bad duration/);
  });
});
