import { expect, it } from "vitest";
import { aggregateEvents, parseGateEvents } from "../src/gate-events.js";
import { usageMerge } from "../src/usage-merge.js";

it("parseGateEvents keeps well-formed events only, 200 at most, names up to 64 characters", () => {
  for (const junk of [undefined, null, "x", {}, { events: "not-an-array" }]) {
    expect(parseGateEvents(junk)).toEqual([]);
  }
  const parsed = parseGateEvents({
    events: [
      { type: "action", name: "export", at: 123 },
      { type: "bogus", name: "x", at: 1 },
      { type: "feature", name: "", at: 1 },
      { type: "action", name: "x".repeat(65), at: 1 },
      { type: "session", name: "session", at: "not-a-number" },
      "junk",
      null,
    ],
  });
  expect(parsed).toEqual([
    { type: "action", name: "export", at: 123 },
    { type: "session", name: "session", at: 0 },
  ]);
  const flood = Array.from({ length: 500 }, () => ({ type: "action", name: "a", at: 1 }));
  expect(parseGateEvents({ events: flood })).toHaveLength(200);
});

it("usageMerge nests counters as maps (a dotted key stays one key) and never moves lastEventAt back", () => {
  const inc = (by: number) => ({ increment: by });
  const batch = aggregateEvents([
    { type: "action", name: "export", at: 10 },
    { type: "action", name: "export", at: 20 },
    { type: "feature", name: "export.pdf", at: 30 },
    { type: "session", name: "session", at: 15 },
  ]);
  // set() with a dotted key would store "features.export.pdf" as one literal field.
  expect(usageMerge(batch, undefined, inc)).toEqual({
    actions: { export: { increment: 2 } },
    features: { "export.pdf": { increment: 1 } },
    sessions: { increment: 1 },
    lastEventAt: 30,
  });
  expect(usageMerge(batch, 99, inc)).not.toHaveProperty("lastEventAt");
});
