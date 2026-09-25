import assert from "node:assert/strict";
import { test } from "node:test";

import { commandLine, quoteArg, run, runCaptured } from "../lib/run.js";

test("commandLine: on Windows a bare command runs through the shell, arguments quoted", () => {
  // firebase and pnpm are .cmd shims there: without a shell they are ENOENT.
  assert.deepEqual(commandLine("firebase", ["apps:create", "web", "My Ext", "--project", "p"], "win32"), {
    file: 'firebase apps:create web "My Ext" --project p',
    args: [],
    shell: true,
  });
  assert.deepEqual(
    commandLine("firebase", ["firestore:databases:create", "(default)"], "win32").file,
    'firebase firestore:databases:create "(default)"',
  );
});

test("commandLine: absolute paths and every other platform run the file directly", () => {
  const node = "C:\\Program Files\\nodejs\\node.exe";
  assert.deepEqual(commandLine(node, ["seed.mjs"], "win32"), { file: node, args: ["seed.mjs"], shell: false });
  assert.deepEqual(commandLine("firebase", ["use", "My Ext"], "darwin"), {
    file: "firebase",
    args: ["use", "My Ext"],
    shell: false,
  });
  assert.deepEqual(commandLine("pnpm", ["typecheck"], "linux"), { file: "pnpm", args: ["typecheck"], shell: false });
});

test("quoteArg: plain words stay, spaces, quotes and shell characters are quoted", () => {
  assert.equal(quoteArg("--non-interactive"), "--non-interactive");
  assert.equal(quoteArg("-"), "-");
  assert.equal(quoteArg("Tom & Jerry"), '"Tom & Jerry"');
  assert.equal(quoteArg('say "hi"'), '"say \\"hi\\""');
  assert.equal(quoteArg(""), '""');
});

test("run: stdout back, a failed command throws with its status", () => {
  assert.equal(run(process.execPath, ["-e", "process.stdout.write('ok')"], { encoding: "utf8" }), "ok");
  assert.throws(
    () => run(process.execPath, ["-e", "process.exit(3)"], { stdio: "ignore" }),
    (error) => /** @type {{ status?: number }} */ (error).status === 3,
  );
});

test("runCaptured: keeps both streams in order, feeds stdin, and puts them on the error when the command fails", async () => {
  const done = await runCaptured(
    process.execPath,
    ["-e", "process.stdout.write('a'); process.stderr.write('b'); process.stdin.pipe(process.stdout)"],
    { input: "c" },
  );
  assert.equal(done.stdout, "ac");
  assert.equal(done.stderr, "b");
  assert.equal(done.output.length, 3);
  await assert.rejects(
    runCaptured(process.execPath, ["-e", "console.log('what went wrong'); process.exit(2)"]),
    (error) => {
      const failed = /** @type {{ status?: number, output?: string }} */ (error);
      return failed.status === 2 && failed.output === "what went wrong\n";
    },
  );
});
