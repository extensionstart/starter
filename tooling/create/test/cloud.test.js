import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import {
  apiErrorMessage,
  askOauthClientId,
  request,
  retry,
  validateOauthClientId,
  writeEnvFile,
} from "../lib/cloud.js";

test("retry: tries until an answer is accepted, pausing the given waits in between, and returns the last answer", async () => {
  for (const [answers, waits, calls, waited, last] of [
    [["ok"], [1, 2, 3], 1, [], "ok"],
    [["no", "no", "ok"], [1, 2, 3], 3, [1, 2], "ok"],
    [["no"], [1, 2, 3], 4, [1, 2, 3], "no"],
    [["no"], [], 1, [], "no"],
  ]) {
    let n = 0;
    /** @type {number[]} */
    const slept = [];
    const result = await retry(async () => answers[Math.min(n++, answers.length - 1)], {
      done: (answer) => answer === "ok",
      waits,
      sleep: async (ms) => void slept.push(ms),
    });
    assert.equal(result, last);
    assert.equal(n, calls, `${answers} with ${waits.length} waits`);
    assert.deepEqual(slept, waited);
  }
});

test("request: JSON out and in, the token as a header, and never a throw", async () => {
  /** @type {any[]} */
  const seen = [];
  const answer = (status, text) => async (url, init) => {
    seen.push({ url, init });
    return { ok: status < 300, status, text: async () => text };
  };
  assert.deepEqual(
    await request("https://x.test/a", {
      method: "POST",
      token: "t",
      body: { a: 1 },
      fetchImpl: answer(200, '{"b":2}'),
    }),
    {
      ok: true,
      status: 200,
      data: { b: 2 },
    },
  );
  assert.equal(seen[0].init.headers.Authorization, "Bearer t");
  assert.equal(seen[0].init.headers["Content-Type"], "application/json");
  assert.equal(seen[0].init.body, '{"a":1}');
  assert.deepEqual(await request("https://x.test", { fetchImpl: answer(500, "boom") }), {
    ok: false,
    status: 500,
    data: "boom",
  });
  assert.deepEqual(await request("https://x.test", { fetchImpl: answer(204, "") }), {
    ok: true,
    status: 204,
    data: null,
  });
  const down = await request("https://x.test", {
    fetchImpl: async () => {
      throw new Error("getaddrinfo ENOTFOUND x.test");
    },
  });
  assert.deepEqual(down, { ok: false, status: 0, data: "getaddrinfo ENOTFOUND x.test" });
});

test("apiErrorMessage: the status and the API's own first line, or the network error", () => {
  for (const [answer, message] of [
    [{ status: 401, data: { message: "Unauthorized" } }, "HTTP 401: Unauthorized"],
    [{ status: 404, data: { error: { message: "No database\nmore" } } }, "HTTP 404: No database"],
    [{ status: 500, data: "boom" }, "HTTP 500: boom"],
    [{ status: 404, data: null }, "HTTP 404"],
    [{ status: 0, data: "fetch failed" }, "network error: fetch failed"],
  ]) {
    assert.equal(apiErrorMessage(answer), message);
  }
});

test("writeEnvFile: the file when it is there, else its template; values or a transform", () => {
  const root = mkdtempSync(join(tmpdir(), "extstart-env-"));
  try {
    mkdirSync(join(root, "apps"));
    writeFileSync(join(root, "apps/.env.example"), "A= # TODO\nB=2\n");
    assert.equal(writeEnvFile(root, "apps/.env", { A: "1" }), false, "created from the template");
    assert.equal(readFileSync(join(root, "apps/.env"), "utf8"), "A=1\nB=2\n");
    assert.equal(
      writeEnvFile(root, "apps/.env", (source) => source.replace("B=2", "B=3")),
      true,
    );
    assert.equal(readFileSync(join(root, "apps/.env"), "utf8"), "A=1\nB=3\n");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("validateOauthClientId and askOauthClientId: a client id, or nothing written", async () => {
  for (const [id, valid] of [
    ["123456789-abc0def.apps.googleusercontent.com", true],
    ["not-a-client-id", false],
    ["evil.apps.googleusercontent.com.attacker.io", false],
    ["", false],
  ]) {
    assert.equal(validateOauthClientId(id) === null, valid, id);
  }
  const lines = [];
  const asked = (answer) => askOauthClientId({ ask: async () => answer }, "rerun", (l) => lines.push(l));
  assert.equal(await asked(" 1-x.apps.googleusercontent.com "), "1-x.apps.googleusercontent.com");
  assert.equal(await asked(""), null);
  assert.deepEqual(lines, [], "skipping says nothing");
  assert.equal(await asked("nope"), null);
  assert.match(lines.join("\n"), /apps\.googleusercontent\.com/);
});
