/**
 * Color palettes: the brand colors of the extension and its website. Each
 * is one CSS file in packages/ui/palettes/, imported on the first lines of
 * the extension's assets/tailwind.css and the website's global.css;
 * choosing one rewrites those import lines. The pages outside that build
 * (the hosted pages' page.css and the uninstall page, the Supabase copies
 * in return-pages.ts, the store asset templates) mark each palette color
 * with its token instead,
 * `--eyebrow: #dd2c00; /* palette: accent-800 *\/`, and choosing a palette
 * rewrites the marked values from the palette file. Pure; unit tested in
 * guards/palettes.test.js, which also checks every palette's contrast.
 */

/**
 * The palettes packages/ui/palettes/ ships, in menu order; ember is the
 * kit's own. A buyer's own palette is another file in that folder, offered
 * after these (questions.js).
 */
export const PALETTES = {
  ember: { hint: "bright orange, dark button labels, warm grays (the kit's own)" },
  blue: { hint: "clear blue, white button labels, cool grays" },
  violet: { hint: "saturated violet, white button labels, cool grays" },
  teal: { hint: "deep teal, white button labels, green-tinted grays" },
  pink: { hint: "hot pink, white button labels, rosy grays" },
  mono: { hint: "black and white: the button flips with the theme" },
};

/** Where a palette's file lives, repo-relative. */
export const paletteFile = (/** @type {string} */ palette) => `packages/ui/palettes/${palette}.css`;

/** Repo-relative stylesheets that import a palette: the extension's, then the website's (optional module). */
export const PALETTE_FILES = ["apps/extension/assets/tailwind.css", "apps/site/src/styles/global.css"];

/**
 * Repo-relative files with marked palette colors. page.css styles the
 * pages Firebase Hosting serves (backend-firebase); the uninstall page
 * adds its own colors (uninstall-feedback); return-pages.ts holds the
 * Supabase function's generated copies of the return pages, page.css
 * inlined, as JSON strings (backend-supabase). A clone keeps the ones its
 * modules own.
 * @type {Array<{ path: string, embedded?: boolean }>}
 */
export const PALETTE_PAGES = [
  { path: "backend/firebase-hosting/public/page.css" },
  { path: "backend/firebase-hosting/public/uninstall.html" },
  { path: "backend/supabase/functions/api/return-pages.ts", embedded: true },
  { path: "apps/extension/store-assets/templates/store.css" },
];

const IMPORT = /^(@import\s+"[^"\n]*\/palettes\/)([a-z0-9-]+)(\.css";)/m;

/**
 * The palette a stylesheet imports, or null when it imports none.
 * @param {string} source
 * @returns {string | null}
 */
export function detectPalette(source) {
  return IMPORT.exec(source)?.[2] ?? null;
}

/** A palette name: its file name in packages/ui/palettes/, without `.css`. */
export const PALETTE_NAME = /^[a-z0-9-]+$/;

/**
 * Point a stylesheet's palette import at `palette`.
 * @param {string} source content of one of PALETTE_FILES
 * @param {string} palette a palette's name
 * @returns {{ output: string, changed: boolean }}
 */
export function applyPalette(source, palette) {
  if (!PALETTE_NAME.test(palette)) throw new Error(`"${palette}" is not a palette name (lowercase letters, digits, -)`);
  if (!IMPORT.test(source)) throw new Error("no palette import (packages/ui/palettes/<name>.css) found");
  const output = source.replace(IMPORT, `$1${palette}$3`);
  return { output, changed: output !== source };
}

/* ---------------- reading a palette ---------------- */

/**
 * @typedef {Map<string, string>} Vars `--color-<name>` declarations, name → value
 * @typedef {{ light: Vars, dark: Vars }} Themes
 * @typedef {[number, number, number]} Lab an oklab color
 */

/**
 * The `--color-*` declarations of a stylesheet, by theme: `light` is
 * everything outside the `.dark` rule; `dark` is the light values with the
 * `.dark` rule's on top, as the cascade applies them.
 * @param {string} css
 * @returns {Themes}
 */
export function readThemes(css) {
  const source = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const read = (/** @type {string} */ text) =>
    new Map([...text.matchAll(/--color-([a-z0-9-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]));
  const open = source.indexOf(".dark {");
  if (open === -1) {
    const light = read(source);
    return { light, dark: new Map(light) };
  }
  let close = source.length;
  for (let depth = 0, i = source.indexOf("{", open); i < source.length; i++) {
    if (source[i] === "{") depth++;
    if (source[i] === "}" && --depth === 0) {
      close = i;
      break;
    }
  }
  const light = read(source.slice(0, open) + source.slice(close + 1));
  return { light, dark: new Map([...light, ...read(source.slice(open, close))]) };
}

/** Split on the commas at the top level of a function's arguments. */
function args(/** @type {string} */ inner) {
  /** @type {string[]} */
  const parts = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < inner.length; i++) {
    if (inner[i] === "(") depth++;
    if (inner[i] === ")") depth--;
    if (inner[i] === "," && depth === 0) {
      parts.push(inner.slice(start, i).trim());
      start = i + 1;
    }
  }
  return [...parts, inner.slice(start).trim()];
}

const toLinear = (/** @type {number} */ c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const fromLinear = (/** @type {number} */ c) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);
const clamp = (/** @type {number} */ c) => Math.min(1, Math.max(0, c));

/** @returns {Lab} */
function hexToLab(/** @type {string} */ hex) {
  const h = hex.length === 4 ? [...hex.slice(1)].map((c) => c + c).join("") : hex.slice(1);
  const [r, g, b] = [0, 2, 4].map((i) => toLinear(parseInt(h.slice(i, i + 2), 16) / 255));
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

/**
 * A color as linear sRGB, each channel clamped to the gamut.
 * @param {Lab} lab
 */
function toLinearRgb([L, a, b]) {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ].map(clamp);
}

/**
 * Follow a `var(--color-*)` chain to the value at its end.
 * @param {string} value
 * @param {Vars} vars
 * @returns {string}
 */
function follow(value, vars, seen = /** @type {string[]} */ ([])) {
  const ref = /^var\(--color-([a-z0-9-]+)\)$/.exec(value);
  if (!ref) return value;
  const next = vars.get(ref[1]);
  if (next === undefined || seen.includes(ref[1])) throw new Error(`--color-${ref[1]} is not defined`);
  return follow(next, vars, [...seen, ref[1]]);
}

/**
 * A color value as oklab: hex, oklch(), var(--color-*), or
 * color-mix(in oklab, …), resolved the way the browser resolves it.
 * @param {string} value
 * @param {Vars} vars
 * @returns {Lab}
 */
export function resolveColor(value, vars) {
  const end = follow(value, vars);
  if (end.startsWith("#")) return hexToLab(end);
  const lch = /^oklch\(\s*([\d.]+)(%?)\s+([\d.]+)\s+([\d.]+)\s*\)$/.exec(end);
  if (lch) {
    const L = Number(lch[1]) / (lch[2] ? 100 : 1);
    const [C, H] = [Number(lch[3]), (Number(lch[4]) * Math.PI) / 180];
    return [L, C * Math.cos(H), C * Math.sin(H)];
  }
  const mix = /^color-mix\(in oklab,(.*)\)$/.exec(end);
  if (mix) {
    const [a, b] = args(mix[1]).map((part) => {
      const weighted = /^(.*?)\s+([\d.]+)%$/.exec(part);
      return weighted ? { color: weighted[1], share: Number(weighted[2]) / 100 } : { color: part, share: null };
    });
    const t = b.share ?? (a.share === null ? 0.5 : 1 - a.share);
    const [x, y] = [resolveColor(a.color, vars), resolveColor(b.color, vars)];
    return /** @type {Lab} */ (x.map((v, i) => v * (1 - t) + y[i] * t));
  }
  throw new Error(`cannot read the color "${value}"`);
}

/** @param {Lab} lab */
const rgb255 = (lab) => toLinearRgb(lab).map((c) => Math.round(fromLinear(c) * 255));

/**
 * An oklab color as a `#rrggbb` hex.
 * @param {Lab} lab
 */
export const hex = (lab) =>
  `#${rgb255(lab)
    .map((c) => c.toString(16).padStart(2, "0"))
    .join("")}`;

/**
 * Stylesheets stacked the way the cascade stacks them: a palette, then the
 * kit's roles (apps/extension/assets/tailwind.css). Light is every sheet's
 * light values in order; dark adds every sheet's dark values on top. The
 * seller site's palette scene and the contrast test read palettes this way.
 * @param {...Themes} sheets
 * @returns {Themes}
 */
export function stackThemes(...sheets) {
  const light = new Map(sheets.flatMap((sheet) => [...sheet.light]));
  return { light, dark: new Map([...light, ...sheets.flatMap((sheet) => [...sheet.dark])]) };
}

/* ---------------- marked colors ---------------- */

/** `prop: value; /* palette[ dark]: token[ / N%] *\/`, several to a line allowed. */
const MARKED =
  /([a-z0-9-]+:[ \t]*)([^;{}\n]+?)(;[ \t]*\/\*[ \t]*palette([ \t]+dark)?:[ \t]*([a-z0-9-]+)(?:[ \t]*\/[ \t]*([\d.]+)%)?[ \t]*\*\/)/g;

/**
 * Rewrite every marked color in `source` from `themes` (readThemes of the
 * palette file). A marked value becomes the token's value as the palette
 * writes it (hex or oklch), `rgba(r, g, b, a)` with an alpha, or a hex
 * when the palette computes it (a color-mix); `palette dark:` reads the
 * dark theme, for the roles that change with it (mono's `brand`).
 * @param {string} source
 * @param {Themes} themes
 * @returns {{ output: string, changed: boolean }}
 */
export function recolor(source, themes) {
  // Every mark must be one the pattern reads: a mark it skipped would keep its old color unnoticed.
  const unread = source
    .split("\n")
    .find((line) => (line.match(/\/\*[ \t]*palette\b/g) ?? []).length !== [...line.matchAll(MARKED)].length);
  if (unread !== undefined)
    throw new Error(`a palette mark that is not \`prop: value; /* palette: token */\`: ${unread.trim()}`);
  const output = source.replace(MARKED, (_match, property, _value, mark, dark, token, percent) => {
    const vars = dark ? themes.dark : themes.light;
    if (!vars.has(token)) throw new Error(`the palette has no --color-${token}`);
    const end = follow(`var(--color-${token})`, vars);
    /** @type {string} */
    let value;
    if (percent !== undefined) {
      value = `rgba(${rgb255(resolveColor(end, vars)).join(", ")}, ${Number(percent) / 100})`;
    } else if (end.startsWith("#") || end.startsWith("oklch(")) {
      value = end;
    } else {
      value = hex(resolveColor(end, vars));
    }
    return `${property}${value}${mark}`;
  });
  return { output, changed: output !== source };
}

/**
 * recolor() for a module of generated pages: each `  name: "<html>",` line
 * of backend/supabase/functions/api/return-pages.ts is a JSON string.
 * @param {string} source
 * @param {Themes} themes
 * @returns {{ output: string, changed: boolean }}
 */
export function recolorEmbedded(source, themes) {
  const output = source.replace(
    /^(\s+[a-z]+: )(".*"),$/gm,
    (_line, key, json) => `${key}${JSON.stringify(recolor(JSON.parse(json), themes).output)},`,
  );
  return { output, changed: output !== source };
}
