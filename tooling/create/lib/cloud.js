/**
 * What the cloud steps (firebase-setup.js, supabase-setup.js,
 * payments-setup.js) share: an HTTP call that never throws, a retry loop,
 * the dotenv writer, and the prompts two steps ask the same way.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { setEnv } from "./env-file.js";
import { ensureExtensionKey, KEY_WRITTEN } from "./extension-key.js";
import { color } from "./prompts.js";

/** @param {number} ms */
export const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * @typedef {{ ok: boolean, status: number, data: any }} Answer data is the
 *   parsed JSON body, else its text, else null. Status 0 is a network
 *   error, with its message in data.
 */

/**
 * One HTTP call that never throws. A plain object body goes out as JSON, a
 * string or FormData as it is. The token only ever goes in a header.
 * @param {string} url
 * @param {{ method?: string, token?: string, body?: unknown, headers?: Record<string, string>, fetchImpl?: typeof fetch }} [opts]
 * @returns {Promise<Answer>}
 */
export async function request(url, { method = "GET", token, body, headers = {}, fetchImpl = fetch } = {}) {
  const json = body !== undefined && typeof body !== "string" && !(body instanceof FormData);
  try {
    const res = await fetchImpl(url, {
      method,
      headers: {
        ...(token === undefined ? {} : { Authorization: `Bearer ${token}` }),
        ...(json ? { "Content-Type": "application/json" } : {}),
        ...headers,
      },
      body: json ? JSON.stringify(body) : /** @type {string | FormData | undefined} */ (body),
    });
    const text = await res.text();
    let data = null;
    try {
      data = text === "" ? null : JSON.parse(text);
    } catch {
      data = text;
    }
    return { ok: res.ok, status: res.status, data };
  } catch (error) {
    return { ok: false, status: 0, data: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * One line out of a failed answer: the status and the API's own message.
 * @param {{ status: number, data: any }} answer
 */
export function apiErrorMessage({ status, data }) {
  const detail =
    typeof data === "string"
      ? data
      : (data?.message ?? data?.error?.message ?? data?.error ?? (data === null ? "" : JSON.stringify(data)));
  const text = String(detail).split("\n")[0].slice(0, 200);
  return status === 0 ? `network error: ${text}` : `HTTP ${status}${text ? `: ${text}` : ""}`;
}

/**
 * Call `attempt` until `done` accepts its result, pausing `waits[i]` before
 * try i + 2. Returns the last result, accepted or not.
 * @template T
 * @param {() => Promise<T>} attempt
 * @param {{ done: (result: T) => boolean, waits: readonly number[], sleep?: (ms: number) => Promise<void> }} opts
 * @returns {Promise<T>}
 */
export async function retry(attempt, { done, waits, sleep = wait }) {
  let result = await attempt();
  for (const ms of waits) {
    if (done(result)) break;
    await sleep(ms);
    result = await attempt();
  }
  return result;
}

/**
 * Change a dotenv file, starting from its `.example` template when the file
 * does not exist yet. Returns whether it existed.
 * @param {string} root repo root
 * @param {string} rel e.g. apps/extension/.env
 * @param {Record<string, string | null | undefined> | ((source: string) => string)} change
 *   values to set, or a transform of the whole source
 */
export function writeEnvFile(root, rel, change) {
  const path = join(root, rel);
  const existed = existsSync(path);
  const source = readFileSync(existed ? path : `${path}.example`, "utf8");
  writeFileSync(path, typeof change === "function" ? change(source) : setEnv(source, change));
  return existed;
}

/**
 * A Google OAuth client id (`<id>.apps.googleusercontent.com`). Returns
 * what is wrong, or null.
 * @param {string} id
 */
export function validateOauthClientId(id) {
  if (/^[A-Za-z0-9._-]+\.apps\.googleusercontent\.com$/.test(id)) return null;
  return "That does not look like an OAuth client id (expected <id>.apps.googleusercontent.com).";
}

/**
 * The Google OAuth client id, pasted. null when skipped, or when it does
 * not look like one (after saying so).
 * @param {{ ask: Function }} prompter
 * @param {string} rerun the command that adds it later
 * @param {(line: string) => void} log
 */
export async function askOauthClientId(prompter, rerun, log) {
  const id = (
    await prompter.ask(`\nPaste your Google OAuth client id now (Enter skips; ${rerun} adds it later)`, "")
  ).trim();
  if (id === "") return null;
  const invalid = validateOauthClientId(id);
  if (invalid === null) return id;
  log(`  not written: ${invalid}`);
  return null;
}

/**
 * The extension ID the committed public key fixes (extension-key.js). The
 * first run creates the key and says so. null when the file is not a key.
 * @param {string} root repo root
 * @param {(line: string) => void} log
 */
export function extensionId(root, log) {
  const ext = ensureExtensionKey(root);
  if (ext.id !== null && ext.created) log(`  ${color.ok("✓")} ${KEY_WRITTEN}`);
  return ext.id;
}
