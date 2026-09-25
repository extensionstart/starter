import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { nodeVersionProblem, REQUIRED_NODE } from "../lib/node-version.js";

test("nodeVersionProblem: 22.12 and newer pass; older Nodes get the install hint", () => {
  for (const ok of ["22.12.0", "22.14.1", "23.0.0", "24.3.0"]) assert.equal(nodeVersionProblem(ok), null, ok);
  for (const old of ["20.18.0", "22.11.9", "18.20.4"]) {
    const problem = nodeVersionProblem(old) ?? "";
    assert.ok(problem.includes(REQUIRED_NODE), old);
    assert.ok(problem.includes(old), old);
    assert.match(problem, /nvm install/);
  }
});

test("the wizard's engines field says the same Node", () => {
  const pkg = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../package.json"), "utf8"));
  assert.equal(pkg.engines.node, `>=${REQUIRED_NODE.replace(/\.0$/, "")}`);
});
