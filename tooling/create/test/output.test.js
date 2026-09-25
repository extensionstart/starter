import assert from "node:assert/strict";
import { test } from "node:test";

import { createPalette } from "../lib/prompts.js";
import { formatElapsed, printCaptured, task } from "../lib/output.js";

const c = createPalette(false);
const pipe = { isTTY: false, write: () => true };

test("formatElapsed: seconds, then minutes and padded seconds", () => {
  assert.equal(formatElapsed(400), "0s");
  assert.equal(formatElapsed(45_000), "45s");
  assert.equal(formatElapsed(125_000), "2m 05s");
});

test("task: a pipe gets the result line only, from the value when done is a function", async () => {
  const lines = [];
  const log = (l = "") => lines.push(l);
  assert.equal(await task("Creating the products", async () => 7, { log, stream: pipe, c }), 7);
  await task("Deploying the API", async () => "https://api", {
    done: (url) => `API deployed: ${url}`,
    log,
    stream: pipe,
    c,
  });
  await task("Checking", async () => null, { done: null, log, stream: pipe, c });
  assert.deepEqual(lines, ["  ✓ Creating the products", "  ✓ API deployed: https://api"]);
});

test("task: a failure prints its ✗ line and rethrows; printCaptured shows what the command said", async () => {
  const lines = [];
  const log = (l = "") => lines.push(l);
  const error = Object.assign(new Error("exit 1"), { output: "Error: no billing account\n\n" });
  await assert.rejects(
    task("Deploying the API", async () => Promise.reject(error), { failed: "API deploy failed", log, stream: pipe, c }),
    /exit 1/,
  );
  printCaptured(error, log);
  printCaptured(new Error("nothing captured"), log);
  assert.deepEqual(lines, ["  ✗ API deploy failed", "    Error: no billing account"]);
  await assert.rejects(task("Quiet", async () => Promise.reject(error), { failed: null, log, stream: pipe, c }));
  assert.equal(lines.length, 2, "failed: null prints nothing");
});

test("task: a terminal draws the spinner on one line and clears it before the result", async () => {
  const written = [];
  const tty = { isTTY: true, columns: 40, write: (chunk) => written.push(chunk) };
  const lines = [];
  await task("Deploying the API", async () => new Promise((resolve) => setTimeout(resolve, 200)), {
    done: "API deployed",
    log: (l = "") => lines.push(l),
    stream: tty,
    c,
  });
  assert.equal(written[0], "\r  ⠋ Deploying the API…\x1b[K");
  assert.ok(written.length >= 2, "the frames advance while the work runs");
  assert.equal(written.at(-1), "\r\x1b[K", "cleared before the ✓ line");
  assert.deepEqual(lines, ["  ✓ API deployed"]);
});
