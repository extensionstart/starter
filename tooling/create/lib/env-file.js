/**
 * Dotenv files as the wizard reads and writes them (apps/extension/.env,
 * backend/functions/.env, and their .env.example templates): one line
 * grammar, one reader, one writer, so a value means the same thing
 * wherever it is read. Pure: source in, source out.
 *
 * Grammar: `NAME=value` is an active line; `#NAME=value` (no space after
 * the `#`) is the template's commented-out slot for an optional value;
 * every other line is prose or blank and is kept as it is. A value may be
 * quoted; unquoted, it ends at a `#` (a trailing comment), as in dotenv.
 */

/**
 * @param {string} line
 * @returns {{ name: string, commented: boolean, raw: string } | null}
 */
export function parseEnvLine(line) {
  const match = /^(#?)([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line.replace(/\r$/, ""));
  return match ? { name: match[2], commented: match[1] === "#", raw: match[3] } : null;
}

/** @param {string} raw the text after `NAME=` */
function parseValue(raw) {
  const value = raw.trimStart();
  const quote = value[0];
  if (quote === '"' || quote === "'") {
    const end = value.indexOf(quote, 1);
    if (end !== -1) return value.slice(1, end);
  }
  const hash = value.indexOf("#");
  return (hash === -1 ? value : value.slice(0, hash)).trim();
}

/**
 * The value of the active `NAME=` line, or null when the file has none (a
 * commented-out slot does not count).
 * @param {string} source
 * @param {string} name
 */
export function readEnv(source, name) {
  for (const line of source.split("\n")) {
    const parsed = parseEnvLine(line);
    if (parsed && !parsed.commented && parsed.name === name) return parseValue(parsed.raw);
  }
  return null;
}

/**
 * True when the file has a line for `name`, active or commented out.
 * @param {string} source
 * @param {string} name
 */
export function hasEnv(source, name) {
  return source.split("\n").some((line) => parseEnvLine(line)?.name === name);
}

/**
 * Set vars. Each value replaces the active `NAME=` line, else the
 * commented-out `#NAME=` slot, else it is appended after a blank line.
 * A replaced line loses its trailing `# TODO` hint (the value is real
 * now); every other line stays. null/undefined values are skipped.
 * @param {string} source
 * @param {Record<string, string | null | undefined>} values
 */
export function setEnv(source, values) {
  const lines = source.split("\n");
  /** @type {string[]} */
  const appends = [];
  for (const [name, value] of Object.entries(values)) {
    if (value === null || value === undefined) continue;
    const at = (commented) =>
      lines.findIndex((line) => {
        const parsed = parseEnvLine(line);
        return parsed !== null && parsed.name === name && parsed.commented === commented;
      });
    const index = at(false) !== -1 ? at(false) : at(true);
    if (index === -1) appends.push(`${name}=${value}`);
    else lines[index] = `${name}=${value}${lines[index].endsWith("\r") ? "\r" : ""}`;
  }
  if (appends.length > 0) {
    while (lines.length > 0 && lines[lines.length - 1].trim() === "") lines.pop();
    if (lines.length > 0) lines.push("");
    lines.push(...appends, "");
  }
  return lines.join("\n");
}

/**
 * Comment out the active `NAME=` lines of the given vars (`NAME=v` →
 * `#NAME=v`), leaving the value in place for whoever switches it back on.
 * @param {string} source
 * @param {string[]} names
 */
export function unsetEnv(source, names) {
  return source
    .split("\n")
    .map((line) => {
      const parsed = parseEnvLine(line);
      return parsed && !parsed.commented && names.includes(parsed.name) ? `#${line}` : line;
    })
    .join("\n");
}
