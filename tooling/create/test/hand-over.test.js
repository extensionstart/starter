import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

/**
 * `pnpm create extstart` runs the copy published on npm, which can be older
 * than the clone. A copy running from outside the clone must hand over to
 * tooling/create inside the clone (the clone is authoritative); the clone's
 * own copy, and a copy with no clone around, must not.
 */
const here = dirname(fileURLToPath(import.meta.url));
const wizardDir = resolve(here, "..");
const repoRoot = resolve(wizardDir, "../..");
/** Written into the outside copy's help: whoever prints it is that copy. */
const OUTSIDE = "OUTSIDE-COPY-HELP";

function run(script, cwd) {
  return spawnSync(process.execPath, [script, "--help"], {
    cwd,
    encoding: "utf8",
  });
}

test("a copy outside the clone hands over to tooling/create", () => {
  const outside = mkdtempSync(join(tmpdir(), "create-extstart-npm-"));
  try {
    cpSync(join(wizardDir, "index.js"), join(outside, "index.js"));
    cpSync(join(wizardDir, "lib"), join(outside, "lib"), { recursive: true });
    const args = join(outside, "lib/args.js");
    writeFileSync(
      args,
      readFileSync(args, "utf8").replace("Usage: create-extstart", `${OUTSIDE} Usage: create-extstart`),
    );
    const inClone = run(join(outside, "index.js"), repoRoot);
    assert.equal(inClone.status, 0);
    assert.match(inClone.stdout, /^create-extstart/, "no notice line ahead of the clone's output");
    assert.match(inClone.stdout, /Usage: create-extstart/);
    assert.ok(!inClone.stdout.includes(OUTSIDE), "the clone's copy answered");

    const noClone = run(join(outside, "index.js"), outside);
    assert.equal(noClone.status, 0);
    assert.ok(noClone.stdout.includes(OUTSIDE), "nothing to hand over to: the copy answers itself");
  } finally {
    rmSync(outside, { recursive: true, force: true });
  }
});

test("the clone's own copy does not hand over to itself", () => {
  const own = run(join(wizardDir, "index.js"), repoRoot);
  assert.equal(own.status, 0);
  assert.match(own.stdout, /^create-extstart/);
});
