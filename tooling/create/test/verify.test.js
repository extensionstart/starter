import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { formatWritten, syncLockfile } from "../lib/verify.js";

test("syncLockfile: re-installs when node_modules exists, skips a clone that never installed", async () => {
  const root = mkdtempSync(join(tmpdir(), "extstart-lock-"));
  try {
    const calls = [];
    const run = async (cwd, args) => {
      calls.push({ cwd, args });
      return true;
    };
    assert.equal(
      await syncLockfile(root, run),
      "skipped",
      "no node_modules: the first pnpm install writes a matching lockfile",
    );
    assert.deepEqual(calls, []);

    mkdirSync(join(root, "node_modules"));
    assert.equal(await syncLockfile(root, run), "synced");
    assert.deepEqual(calls, [{ cwd: root, args: ["install", "--prefer-offline", "--no-frozen-lockfile"] }]);

    assert.equal(await syncLockfile(root, async () => false), "failed");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("formatWritten: formats the files the apply phase wrote with the repo's Prettier, once dependencies are installed", async () => {
  const root = mkdtempSync(join(tmpdir(), "extstart-format-"));
  try {
    const calls = [];
    const run = async (cwd, args) => {
      calls.push({ cwd, args });
      return true;
    };
    const written = join(root, "wxt.config.ts");
    writeFileSync(written, "export default {};\n");
    const deleted = join(root, "gone.ts");

    assert.equal(
      await formatWritten(root, [written], run),
      "skipped",
      "no node_modules: `pnpm format` after install does it",
    );
    assert.deepEqual(calls, []);

    mkdirSync(join(root, "node_modules"));
    assert.equal(await formatWritten(root, [written, deleted], run), "formatted");
    assert.deepEqual(calls, [
      { cwd: root, args: ["exec", "prettier", "--write", "--ignore-unknown", "--log-level", "warn", written] },
    ]);
    assert.equal(await formatWritten(root, [deleted], run), "skipped", "nothing left to format");
    assert.equal(await formatWritten(root, [written], async () => false), "failed");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
