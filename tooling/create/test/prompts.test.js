import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import { test } from "node:test";

import { createPalette, createPrompter, supportsColor } from "../lib/prompts.js";

/** A fake terminal: PassThrough streams that claim to be TTYs. */
function fakeTerminal() {
  const input = new PassThrough();
  input.isTTY = true;
  input.isRaw = false;
  input.setRawMode = (mode) => {
    input.isRaw = mode;
    return input;
  };
  const output = new PassThrough();
  output.isTTY = true;
  output.columns = 100;
  let written = "";
  output.on("data", (chunk) => (written += chunk));
  return { input, output, text: () => written };
}

const CHOICES = [
  { name: "firebase", hint: "Cloud Functions" },
  { name: "supabase", hint: "Edge Functions" },
  { name: "none" },
];

test("terminal select: arrow keys move, Enter picks, the menu collapses to the answer", async () => {
  const term = fakeTerminal();
  const prompter = createPrompter(term.input, term.output, {
    interactive: true,
    color: createPalette(false),
  });
  const picked = prompter.select("\nBackend", CHOICES, "firebase", {
    note: "docs link",
  });
  term.input.write("\x1b[B"); // down
  term.input.write("\r");
  assert.equal(await picked, "supabase");
  assert.match(term.text(), /Backend {2}docs link/);
  assert.match(term.text(), /❯ supabase/);
  assert.ok(term.text().endsWith("Backend  supabase\n"), term.text().slice(-40));
  assert.equal(term.input.isRaw, false, "raw mode is restored");
});

test("terminal select: k/j wrap around, digits jump", async () => {
  const term = fakeTerminal();
  const prompter = createPrompter(term.input, term.output, {
    interactive: true,
    color: createPalette(false),
  });
  const first = prompter.select("Backend", CHOICES, "firebase");
  term.input.write("k"); // up from the first wraps to the last
  term.input.write("\r");
  assert.equal(await first, "none");

  const second = prompter.select("Backend", CHOICES, "none");
  term.input.write("2");
  term.input.write("\r");
  assert.equal(await second, "supabase");
});

test("terminal ask/confirm: typed text wins, empty input takes the default", async () => {
  const term = fakeTerminal();
  const prompter = createPrompter(term.input, term.output, {
    interactive: true,
    color: createPalette(false),
  });
  const typed = prompter.ask("Extension name", "ExtensionStart");
  term.input.write("Acme Notes\r");
  assert.equal(await typed, "Acme Notes");

  const defaulted = prompter.ask("Extension name", "ExtensionStart");
  term.input.write("\r");
  assert.equal(await defaulted, "ExtensionStart");
});

test("terminal confirm: a Yes/No menu on the default, arrows or y/n move, Enter picks", async () => {
  const term = fakeTerminal();
  const prompter = createPrompter(term.input, term.output, {
    interactive: true,
    color: createPalette(false),
  });
  const yes = prompter.confirm("Apply this plan?", true);
  term.input.write("\r");
  assert.equal(await yes, true);
  assert.match(term.text(), /❯ Yes/);

  const arrowed = prompter.confirm("Apply this plan?", true);
  term.input.write("\x1b[B"); // down
  term.input.write("\r");
  assert.equal(await arrowed, false);

  const keyed = prompter.confirm("Apply this plan?", false);
  term.input.write("y");
  term.input.write("\r");
  assert.equal(await keyed, true);
  assert.ok(term.text().endsWith("Apply this plan?  Yes\n"), term.text().slice(-40));
  assert.equal(term.input.isRaw, false, "raw mode is restored");
});

test("piped mode: numbered menu, buffered lines, EOF falls back to defaults", async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  let written = "";
  output.on("data", (chunk) => (written += chunk));
  const prompter = createPrompter(input, output, {
    interactive: false,
    color: createPalette(false),
  });
  input.write("2\nsupabase\n\n");
  input.end();
  assert.equal(await prompter.select("Backend", CHOICES, "firebase"), "supabase");
  assert.equal(await prompter.select("Backend", CHOICES, "firebase"), "supabase");
  assert.equal(await prompter.select("Backend", CHOICES, "firebase"), "firebase");
  assert.equal(await prompter.ask("Name", "Default"), "Default", "EOF takes the default");
  assert.match(written, /\* 1\. firebase {2}Cloud Functions/);
  prompter.close();
});

test("colors: NO_COLOR wins, FORCE_COLOR enables, a non-TTY stays plain", () => {
  assert.equal(supportsColor({ NO_COLOR: "1" }, { isTTY: true }), false);
  assert.equal(supportsColor({ FORCE_COLOR: "1" }, { isTTY: false }), true);
  assert.equal(supportsColor({ TERM: "dumb" }, { isTTY: true }), false);
  assert.equal(supportsColor({}, { isTTY: false }), false);
  assert.equal(supportsColor({}, { isTTY: true }), true);
  assert.equal(createPalette(true).ok("x"), "\x1b[32mx\x1b[39m");
  assert.equal(createPalette(false).ok("x"), "x");
});

test("terminal secret: the typed value never reaches the terminal, the answer comes back trimmed", async () => {
  const term = fakeTerminal();
  const prompter = createPrompter(term.input, term.output, {
    interactive: true,
    color: createPalette(false),
  });
  const answer = prompter.secret("\nStripe secret key", "sk_test_… from the dashboard");
  term.input.write("sk_test_abc123 \r");
  assert.equal(await answer, "sk_test_abc123");
  assert.ok(!term.text().includes("abc123"), term.text());
  assert.match(term.text(), /Stripe secret key sk_test_… from the dashboard/);
  assert.ok(term.text().endsWith("\n"), "the cursor moves to the next line after Enter");
});

test("piped secret: one line, trimmed; EOF is empty", async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  let written = "";
  output.on("data", (chunk) => (written += chunk));
  const prompter = createPrompter(input, output, { interactive: false, color: createPalette(false) });
  const first = prompter.secret("Polar token", "polar_oat_…");
  input.write("  polar_oat_xyz\n");
  assert.equal(await first, "polar_oat_xyz");
  assert.match(written, /Polar token polar_oat_…: /);
  const second = prompter.secret("Webhook secret");
  input.end();
  assert.equal(await second, "");
});
