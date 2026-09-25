/**
 * The wizard's line shapes: plain lines, `key  value` plan rows, ✓ / ✗ / !
 * results, and numbered steps. One factory, so the questions and the run
 * print the same way and a test can collect the lines.
 *
 * A step that takes a while is a `task`: one line with a spinner and the
 * elapsed time while it runs (in a terminal), then ✓ with its result. The
 * commands it starts keep their output (lib/run.js runCaptured), which is
 * printed only when they fail; --verbose streams it instead.
 */
import { stripVTControlCharacters } from "node:util";

import { color } from "./prompts.js";

/** --verbose: commands write to the terminal, and no spinner draws over them. */
let verbose = false;
/** @param {boolean} on */
export const setVerbose = (on) => {
  verbose = on;
};
export const isVerbose = () => verbose;

/** @type {{ clear: () => void, draw: () => void } | null} */
let spinner = null;

/**
 * console.log that steps around a running spinner: the spinner line is
 * cleared, the line printed, and the spinner drawn again below it. Every
 * step logs through this by default.
 * @param {string} [line]
 */
export function print(line = "") {
  spinner?.clear();
  console.log(line);
  spinner?.draw();
}

/**
 * @param {(line?: string) => void} [log]
 * @param {ReturnType<typeof import("./prompts.js").createPalette>} [c]
 */
export function createOutput(log = print, c = color) {
  return {
    /** @param {string} [text] */
    say: (text = "") => log(text),
    /** @param {string} key @param {string} value */
    kv: (key, value) => log(`  ${c.dim(key.padEnd(9))}${value}`),
    /** @param {string} text */
    ok: (text) => log(`  ${c.ok("✓")} ${text}`),
    /** @param {string} text */
    fail: (text) => log(`  ${c.err("✗")} ${text}`),
    /** @param {string} text */
    warn: (text) => log(`  ${c.warn("!")} ${text}`),
    /** @param {number} n @param {string} text */
    step: (n, text) => log(`  ${c.accent(`${n}.`)} ${text}`),
  };
}

/** @typedef {ReturnType<typeof createOutput>} Output */

/** @typedef {{ bold: (s: string) => string, dim: (s: string) => string, accent: (s: string) => string }} Palette */

/**
 * Identity palette: renderChecklist writes plain text unless given colors.
 * @type {Palette}
 */
export const PLAIN = { bold: String, dim: String, accent: String };

/**
 * @typedef {{ title: string, hint?: string, link: string, bullets: string[][] }} ChecklistItem
 *   bullets: each one's lines; the first line gets the "·", the rest indent under it
 */

/**
 * The steps a buyer does by hand in a dashboard: a count, then each step
 * numbered, a dim hint beside its title, the link that opens its screen,
 * and "·" bullets for what to click and why.
 * @param {ChecklistItem[]} items
 * @param {{ one: string, many: string, none: [string, string] }} text the heading after the
 *   count ("One console step…" / "Two console steps…"), and the one line when nothing is open (bold part, rest)
 * @param {Palette} [c]
 * @returns {string[]}
 */
export function renderChecklist(items, text, c = PLAIN) {
  if (items.length === 0) return [`${c.bold(text.none[0])} ${text.none[1]}`];
  const count = ["One", "Two", "Three", "Four"][items.length - 1] ?? String(items.length);
  const lines = [
    `${c.bold(`${count} ${items.length === 1 ? text.one : text.many}`)}${c.dim(" Each link opens the right screen.")}`,
  ];
  items.forEach((item, i) => {
    lines.push("", `  ${c.bold(`${i + 1}  ${item.title}`)}${item.hint ? `   ${c.dim(item.hint)}` : ""}`);
    lines.push(`     ${c.accent(item.link)}`);
    for (const [first, ...rest] of item.bullets)
      lines.push(`     ${c.dim("·")} ${first}`, ...rest.map((l) => `       ${l}`));
  });
  return lines;
}

/** 45s, 2m 05s. @param {number} ms */
export function formatElapsed(ms) {
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`;
}

const FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

/**
 * Run `work` as one line of output. In a terminal a spinner shows `text`
 * and the seconds so far; when it resolves, `done` is printed after a ✓
 * (a function gets the value and the elapsed time; null prints nothing).
 * When it throws, `failed` is printed after a ✗ (null prints nothing) and
 * the error is rethrown for the caller to explain.
 *
 * @template T
 * @param {string} text what is happening, e.g. "Deploying the API"
 * @param {() => Promise<T>} work
 * @param {{
 *   done?: string | null | ((value: T, elapsed: string) => string | null),
 *   failed?: string | null,
 *   log?: (line?: string) => void,
 *   stream?: { isTTY?: boolean, columns?: number, write: (chunk: string) => unknown },
 *   c?: ReturnType<typeof import("./prompts.js").createPalette>,
 * }} [opts]
 * @returns {Promise<T>}
 */
export async function task(
  text,
  work,
  { done = text, failed = text, log = print, stream = process.stdout, c = color } = {},
) {
  const started = Date.now();
  const elapsed = () => formatElapsed(Date.now() - started);
  // A terminal spins; a pipe (CI, tests) gets the result lines only.
  const live = stream.isTTY === true && !verbose && spinner === null;
  if (verbose) log(`  ${c.accent("→")} ${text}`);
  /** @type {ReturnType<typeof setInterval> | null} */
  let timer = null;
  if (live) {
    let frame = 0;
    // columns is 0 or missing on some terminals: then assume 80.
    const width = () => Math.max(20, (stream.columns || 80) - 1);
    spinner = {
      clear: () => void stream.write("\r\x1b[K"),
      draw: () => {
        const seconds = Date.now() - started >= 1000 ? c.dim(` ${elapsed()}`) : "";
        const line = `  ${c.accent(FRAMES[frame % FRAMES.length])} ${text}…${seconds}`;
        // One terminal row, or \r cannot take the line back.
        const fits = stripVTControlCharacters(line).length <= width();
        stream.write(`\r${fits ? line : stripVTControlCharacters(line).slice(0, width())}\x1b[K`);
      },
    };
    spinner.draw();
    timer = setInterval(() => {
      frame++;
      spinner?.draw();
    }, 80);
    timer.unref?.();
  }
  const stop = () => {
    if (timer !== null) clearInterval(timer);
    if (live) {
      spinner?.clear();
      spinner = null;
    }
  };
  try {
    const value = await work();
    stop();
    const line = typeof done === "function" ? done(value, elapsed()) : done;
    if (line !== null) log(`  ${c.ok("✓")} ${line}`);
    return value;
  } catch (error) {
    stop();
    if (failed !== null) log(`  ${c.err("✗")} ${failed}`);
    throw error;
  }
}

/**
 * What a failed command printed, indented under its ✗ line. Nothing when
 * it printed nothing, or when --verbose already streamed it.
 * @param {unknown} error an error from runCaptured
 * @param {(line?: string) => void} [log]
 */
export function printCaptured(error, log = print) {
  if (verbose) return;
  const output = /** @type {{ output?: unknown }} */ (error)?.output;
  const text = typeof output === "string" ? output.replace(/\s+$/, "") : "";
  if (text === "") return;
  for (const line of text.split("\n")) log(`    ${line}`);
}
