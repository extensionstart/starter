/**
 * src/billing/types.ts hand-copies the `mirror:core-billing` blocks of
 * packages/core-billing/src/types.ts (this package cannot import workspace
 * TS). The code inside each pair of blocks must match; comments and
 * whitespace may differ. A clone without the billing module has no
 * core-billing, and nothing to compare.
 */
import { existsSync, readFileSync } from "node:fs";
import { expect, it } from "vitest";

const TRUTH = new URL("../../../packages/core-billing/src/types.ts", import.meta.url);
const COPY = new URL("../src/billing/types.ts", import.meta.url);

/** Each mirror block by name, its code without comments or whitespace. */
function mirrorBlocks(file: URL): Record<string, string> {
  const source = readFileSync(file, "utf8");
  const blocks = source.matchAll(/\/\/ mirror:core-billing:start (\S+)\n([\s\S]*?)\/\/ mirror:core-billing:end \1\n/g);
  return Object.fromEntries(
    [...blocks].map(([, name, code = ""]) => [
      name,
      code.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "").replace(/\s+/g, ""),
    ]),
  );
}

it.skipIf(!existsSync(TRUTH))("the backend's billing types match core-billing's, block for block", () => {
  const truth = mirrorBlocks(TRUTH);
  expect(Object.keys(truth).length).toBeGreaterThan(0);
  expect(mirrorBlocks(COPY)).toEqual(truth);
});
