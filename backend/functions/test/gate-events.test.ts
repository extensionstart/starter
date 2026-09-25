import { describe, expect, it } from "vitest";
import { aggregateEvents, parseGateEvents } from "../src/gate-events.js";
import { usageMerge } from "../src/usage-merge.js";

describe("parseGateEvents", () => {
  it("returns empty for junk bodies", () => {
    expect(parseGateEvents(undefined)).toEqual([]);
    expect(parseGateEvents(null)).toEqual([]);
    expect(parseGateEvents("x")).toEqual([]);
    expect(parseGateEvents({})).toEqual([]);
    expect(parseGateEvents({ events: "not-an-array" })).toEqual([]);
  });

  it("keeps valid events, drops malformed items", () => {
    const parsed = parseGateEvents({
      events: [
        { type: "action", name: "export", at: 123 },
        { type: "bogus", name: "x", at: 1 },
        { type: "feature", name: "", at: 1 },
        { type: "session", name: "session", at: "not-a-number" },
        "junk",
        null,
      ],
    });
    expect(parsed).toEqual([
      { type: "action", name: "export", at: 123 },
      { type: "session", name: "session", at: 0 },
    ]);
  });

  it("caps the batch at 200 events", () => {
    const events = Array.from({ length: 500 }, () => ({ type: "action", name: "a", at: 1 }));
    expect(parseGateEvents({ events })).toHaveLength(200);
  });

  it("rejects oversized names", () => {
    expect(parseGateEvents({ events: [{ type: "action", name: "x".repeat(65), at: 1 }] })).toEqual([]);
  });
});

describe("aggregateEvents", () => {
  it("counts actions/features by name and sessions separately", () => {
    const result = aggregateEvents([
      { type: "action", name: "export", at: 10 },
      { type: "action", name: "export", at: 20 },
      { type: "action", name: "save", at: 5 },
      { type: "feature", name: "premium-demo", at: 30 },
      { type: "session", name: "session", at: 15 },
      { type: "session", name: "session", at: 2 },
    ]);
    expect(result).toEqual({
      counts: { "actions.export": 2, "actions.save": 1, "features.premium-demo": 1 },
      sessions: 2,
      lastEventAt: 30,
    });
  });

  it("handles empty input", () => {
    expect(aggregateEvents([])).toEqual({ counts: {}, sessions: 0, lastEventAt: 0 });
  });
});

describe("usageMerge (the Firestore write)", () => {
  const inc = (by: number) => ({ increment: by });
  const batch = aggregateEvents([
    { type: "action", name: "export", at: 10 },
    { type: "action", name: "export", at: 20 },
    { type: "feature", name: "premium-demo", at: 30 },
    { type: "session", name: "session", at: 15 },
  ]);

  it("nests counters as maps: set() would store a dotted key as one literal field", () => {
    const merge = usageMerge(batch, undefined, inc);
    expect(merge).toEqual({
      actions: { export: { increment: 2 } },
      features: { "premium-demo": { increment: 1 } },
      sessions: { increment: 1 },
      lastEventAt: 30,
    });
    expect(Object.keys(merge).some((key) => key.includes("."))).toBe(false);
  });

  it("keeps the latest lastEventAt: a late batch never moves it back", () => {
    expect(usageMerge(batch, 25, inc)).toHaveProperty("lastEventAt", 30);
    expect(usageMerge(batch, 99, inc)).not.toHaveProperty("lastEventAt");
    // Events without a client time (at 0) leave it alone too.
    expect(usageMerge(aggregateEvents([{ type: "session", name: "session", at: 0 }]), 99, inc)).toEqual({
      sessions: { increment: 1 },
    });
  });

  it("a feature name with a dot stays one key inside its group", () => {
    const merge = usageMerge(aggregateEvents([{ type: "feature", name: "export.pdf", at: 1 }]), 0, inc);
    expect(merge["features"]).toEqual({ "export.pdf": { increment: 1 } });
  });
});
