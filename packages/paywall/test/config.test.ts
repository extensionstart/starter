import { describe, expect, it } from "vitest";
import { resolveConfig } from "../src/config";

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

  it("refuses a product with no free path unless paidOnly", () => {
    expect(() => resolveConfig({ features: { a: "pro" } })).toThrow(/paidOnly/);
    expect(resolveConfig({ features: { a: "pro" }, paidOnly: true }).paidOnly).toBe(true);
  });
});
