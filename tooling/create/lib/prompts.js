/**
 * The wizard's interactive layer: colors plus four prompts (ask, confirm,
 * select, secret). Zero dependencies; the wizard and its setup steps ask
 * questions only through this module, and `--yes` bypasses it entirely.
 *
 * Two modes, picked once per prompter:
 * - terminal (a person at a TTY): arrow-key menus, colored labels, one
 *   readline interface per question so readline never fights the menu for
 *   keypresses.
 * - piped (tests, heredocs, CI): numbered menus and plain line input. Lines
 *   arriving ahead of the prompts are buffered and consumed in order, and
 *   EOF answers every later question with its default instead of hanging.
 */
import { createInterface, emitKeypressEvents } from "node:readline";
import { Writable } from "node:stream";
import { stripVTControlCharacters } from "node:util";

/* ---------------- colors ---------------- */

/**
 * NO_COLOR (any value) wins, then FORCE_COLOR, then TERM=dumb, then "is the
 * output a terminal".
 * @param {NodeJS.ProcessEnv} env
 * @param {{ isTTY?: boolean }} stream
 */
export function supportsColor(env = process.env, stream = process.stdout) {
  if (env.NO_COLOR !== undefined && env.NO_COLOR !== "") return false;
  if (env.FORCE_COLOR !== undefined && env.FORCE_COLOR !== "0") return true;
  if (env.TERM === "dumb") return false;
  return Boolean(stream && stream.isTTY);
}

/** @param {boolean} enabled */
export function createPalette(enabled) {
  const wrap = (open, close) => (text) => (enabled ? `\x1b[${open}m${text}\x1b[${close}m` : String(text));
  return {
    enabled,
    bold: wrap(1, 22),
    dim: wrap(2, 22),
    accent: wrap(36, 39),
    ok: wrap(32, 39),
    warn: wrap(33, 39),
    err: wrap(31, 39),
  };
}

export const color = createPalette(supportsColor());

/* ---------------- prompter ---------------- */

/** @typedef {{ name: string, hint?: string }} Choice */
/**
 * @typedef {{ note?: string, keys?: Record<string, string> }} SelectOptions
 * keys maps a letter to the choice name it moves the pointer to.
 */

/**
 * @param {NodeJS.ReadStream | import("node:stream").Readable} input
 * @param {NodeJS.WriteStream | import("node:stream").Writable} output
 * @param {{ interactive?: boolean, color?: ReturnType<typeof createPalette> }} [options]
 */
export function createPrompter(input = process.stdin, output = process.stdout, options = {}) {
  // A TTY stream carries isTTY; the declared stream types do not all say so.
  /** @param {any} stream */
  const tty = (stream) => stream.isTTY === true;
  const interactive = options.interactive ?? (tty(input) && tty(output));
  const c = options.color ?? createPalette(supportsColor(process.env, { isTTY: tty(output) }));
  return interactive ? terminalPrompter(input, output, c) : pipedPrompter(input, output, c);
}

/** Leading newlines are spacing the caller wants above the question. */
function splitLead(question) {
  const match = /^\n*/.exec(question);
  const lead = match ? match[0] : "";
  return {
    lead,
    title: question.slice(lead.length).replace(/\n+/g, " ").trim(),
  };
}

function terminalPrompter(input, output, c) {
  emitKeypressEvents(input);
  const columns = () => output.columns || 100;
  const fit = (line) => {
    const width = columns();
    if (stripVTControlCharacters(line).length <= width) return line;
    return `${stripVTControlCharacters(line).slice(0, Math.max(0, width - 1))}…`;
  };
  const bail = () => {
    if (typeof input.setRawMode === "function") input.setRawMode(false);
    output.write("\n");
    process.exit(130);
  };

  /** One readline interface per question: created, asked, closed. */
  function question(promptText) {
    return new Promise((resolve) => {
      const rl = createInterface({ input, output, terminal: true });
      rl.on("SIGINT", bail);
      rl.question(promptText, (answer) => {
        rl.close();
        resolve(answer);
      });
    });
  }

  return {
    async ask(q, fallback) {
      const { lead, title } = splitLead(q);
      const hint = fallback !== undefined && fallback !== "" ? c.dim(` (${fallback})`) : "";
      const line = await question(`${lead}${c.bold(title)}${hint} `);
      const answer = line.trim();
      return answer === "" ? (fallback ?? "") : answer;
    },
    /** A Yes/No menu: arrows move, y/n jump, Enter picks. */
    async confirm(q, fallback) {
      const picked = await this.select(q, [{ name: "Yes" }, { name: "No" }], fallback ? "Yes" : "No", {
        keys: { y: "Yes", n: "No" },
      });
      return picked === "Yes";
    },
    /**
     * A value that must not be echoed (an API key): the question goes to
     * the terminal, the keystrokes go to a muted stream. Empty when the
     * buyer just presses Enter.
     * @param {string} q
     * @param {string} [hint] dim text after the question (what the value looks like)
     * @returns {Promise<string>}
     */
    secret(q, hint) {
      const { lead, title } = splitLead(q);
      const muted = new Writable({ write: (_chunk, _encoding, callback) => callback() });
      return new Promise((resolve) => {
        const rl = createInterface({ input, output: muted, terminal: true });
        rl.on("SIGINT", bail);
        output.write(`${lead}${c.bold(title)}${hint ? c.dim(` ${hint}`) : ""} `);
        rl.question("", (answer) => {
          rl.close();
          output.write("\n");
          resolve(answer.trim());
        });
      });
    },
    /**
     * Arrow-key menu. ↑/↓ (or k/j) move, a digit or an options.keys letter
     * jumps (never picks: a stray Enter must not answer the next question),
     * Enter picks. The menu collapses to "Title  answer" once picked.
     * @param {string} q
     * @param {Choice[]} choices
     * @param {string} fallback
     * @param {SelectOptions} [options]
     */
    select(q, choices, fallback, options = {}) {
      return new Promise((resolve) => {
        const { lead, title } = splitLead(q);
        const count = choices.length;
        let index = Math.max(
          0,
          choices.findIndex((choice) => choice.name === fallback),
        );
        const width = Math.max(...choices.map((choice) => choice.name.length));
        // A note that does not fit is dropped whole: a docs link cut in
        // half is worse than no link.
        const withNote = `${c.bold(title)}${options.note ? c.dim(`  ${options.note}`) : ""}`;
        const header = stripVTControlCharacters(withNote).length <= columns() ? withNote : c.bold(title);
        const menu = () =>
          choices
            .map((choice, i) => {
              const active = i === index;
              const pointer = active ? c.accent("❯") : " ";
              const name = active ? c.accent(c.bold(choice.name.padEnd(width))) : choice.name.padEnd(width);
              const hint = choice.hint ? c.dim(`  ${choice.hint}`) : "";
              return fit(`  ${pointer} ${name}${hint}`);
            })
            .join("\n");
        const keyHelp = c.dim("  ↑↓ move · enter picks");
        output.write(`${lead}${header}\n${menu()}\n${keyHelp}\n`);
        const menuLines = count + 1;
        const redraw = () => output.write(`\x1b[${menuLines}A\x1b[J${menu()}\n${keyHelp}\n`);
        const finish = () => {
          input.removeListener("keypress", onKey);
          if (typeof input.setRawMode === "function") input.setRawMode(false);
          input.pause();
          output.write(`\x1b[${menuLines + 1}A\x1b[J${c.bold(title)}  ${c.accent(choices[index].name)}\n`);
          resolve(choices[index].name);
        };
        const onKey = (str, key = {}) => {
          if (key.ctrl && key.name === "c") return bail();
          if (key.name === "up" || key.name === "k") index = (index - 1 + count) % count;
          else if (key.name === "down" || key.name === "j" || key.name === "tab") index = (index + 1) % count;
          else if (key.name === "return" || key.name === "enter") return finish();
          else if (typeof str === "string" && /^[1-9]$/.test(str) && Number(str) <= count) index = Number(str) - 1;
          else if (typeof str === "string" && options.keys?.[str.toLowerCase()] !== undefined)
            index = Math.max(
              0,
              choices.findIndex((choice) => choice.name === options.keys?.[str.toLowerCase()]),
            );
          else return;
          redraw();
        };
        if (typeof input.setRawMode === "function") input.setRawMode(true);
        input.resume();
        input.on("keypress", onKey);
      });
    },
    close() {},
  };
}

function pipedPrompter(input, output, c) {
  const rl = createInterface({ input, output, terminal: false });
  /** @type {string[]} */
  const queued = [];
  /** @type {Array<(line: string | null) => void>} */
  const waiting = [];
  let closed = false;

  rl.on("line", (line) => {
    const next = waiting.shift();
    if (next) next(line);
    else queued.push(line);
  });
  rl.on("close", () => {
    closed = true;
    for (const next of waiting.splice(0)) next(null);
  });

  /** @returns {Promise<string | null>} null = EOF (use the default) */
  function nextLine(promptText) {
    output.write(promptText);
    if (queued.length > 0) return Promise.resolve(queued.shift() ?? "");
    if (closed) return Promise.resolve(null);
    return new Promise((resolve) => waiting.push(resolve));
  }

  return {
    async ask(q, fallback) {
      const { lead, title } = splitLead(q);
      const hint = fallback !== undefined && fallback !== "" ? ` (${fallback})` : "";
      const line = await nextLine(`${lead}${c.bold(title)}${hint}: `);
      const answer = (line ?? "").trim();
      return answer === "" ? (fallback ?? "") : answer;
    },
    async confirm(q, fallback) {
      const { lead, title } = splitLead(q);
      const line = await nextLine(`${lead}${c.bold(title)} [${fallback ? "Y/n" : "y/N"}]: `);
      const answer = (line ?? "").trim().toLowerCase();
      if (answer === "") return fallback;
      return answer === "y" || answer === "yes";
    },
    /** Piped input is not echoed by us anyway: one line, trimmed. */
    async secret(q, hint) {
      const { lead, title } = splitLead(q);
      const line = await nextLine(`${lead}${c.bold(title)}${hint ? c.dim(` ${hint}`) : ""}: `);
      return (line ?? "").trim();
    },
    /**
     * Numbered menu: answer with a number or a name; empty picks the default.
     * @param {string} q
     * @param {Choice[]} choices
     * @param {string} fallback
     * @param {SelectOptions} [options]
     */
    async select(q, choices, fallback, options = {}) {
      const { lead, title } = splitLead(q);
      output.write(`${lead}${c.bold(title)}${options.note ? c.dim(`  ${options.note}`) : ""}\n`);
      choices.forEach((choice, i) => {
        const mark = choice.name === fallback ? "*" : " ";
        output.write(`  ${mark} ${i + 1}. ${choice.name}${choice.hint ? c.dim(`  ${choice.hint}`) : ""}\n`);
      });
      const line = await nextLine(`Choose [1-${choices.length}] (${fallback}): `);
      const answer = (line ?? "").trim();
      if (answer === "") return fallback;
      const byIndex = choices[Number.parseInt(answer, 10) - 1];
      if (byIndex) return byIndex.name;
      const byName = choices.find((choice) => choice.name === answer);
      return byName ? byName.name : fallback;
    },
    close() {
      rl.close();
    },
  };
}
