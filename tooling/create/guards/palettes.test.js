/**
 * Guard: every palette in packages/ui/palettes, your own included,
 * reads in both themes, and the pages with marked colors carry the palette
 * the extension imports.
 */
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  detectPalette,
  hex,
  PALETTE_FILES,
  PALETTE_PAGES,
  paletteFile,
  readThemes,
  recolor,
  resolveColor,
  stackThemes,
} from "../lib/palettes.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const PALETTE_DIR = join(ROOT, "packages/ui/palettes");

/** WCAG contrast ratio of two oklab colors, through the sRGB the browser paints. */
function contrast(x, y) {
  const luminance = (lab) => {
    const [r, g, b] = [1, 3, 5]
      .map((i) => parseInt(hex(lab).slice(i, i + 2), 16) / 255)
      .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const [hi, lo] = [luminance(x), luminance(y)].sort((p, q) => q - p);
  return (hi + 0.05) / (lo + 0.05);
}

/** [text, background, minimum ratio, theme]: 4.5:1 for text, 3:1 for a control's edge. */
const PAIRS = /** @type {const} */ ([
  ["foreground", "background", 4.5],
  ["foreground", "card", 4.5],
  ["foreground", "muted", 4.5],
  ["muted-foreground", "background", 4.5],
  ["muted-foreground", "card", 4.5],
  ["primary", "background", 4.5],
  ["primary", "card", 4.5],
  ["brand-foreground", "brand", 4.5],
  ["secondary-foreground", "secondary", 4.5],
  ["muted-foreground", "secondary", 4.5],
  ["destructive", "background", 4.5],
  ["input", "background", 3],
  // The pages with marked colors: eyebrows, links and small print.
  ["accent-800", "neutral-50", 4.5, "light"],
  ["accent-400", "neutral-950", 4.5, "dark"],
  ["neutral-500", "neutral-50", 4.5, "light"],
  ["neutral-400", "neutral-950", 4.5, "dark"],
]);

// Every palette in the folder, your own included, under the kit's
// gray and status roles (assets/tailwind.css), as the cascade stacks them.
const kit = readThemes(readFileSync(join(ROOT, "apps/extension/assets/tailwind.css"), "utf8"));
const palettes = readdirSync(PALETTE_DIR)
  .filter((file) => file.endsWith(".css"))
  .map((file) => ({
    name: file.slice(0, -".css".length),
    themes: readThemes(readFileSync(join(PALETTE_DIR, file), "utf8")),
  }));

test("every palette: text, the button label and the selected row read in both themes", () => {
  const low = [];
  for (const { name, themes } of palettes) {
    for (const theme of /** @type {const} */ (["light", "dark"])) {
      const vars = stackThemes(themes, kit)[theme];
      for (const [text, surface, min, only] of PAIRS) {
        if (only && only !== theme) continue;
        const ratio = contrast(
          resolveColor(`var(--color-${text})`, vars),
          resolveColor(`var(--color-${surface})`, vars),
        );
        if (ratio < min) low.push(`${name}, ${theme}: ${text} on ${surface} is ${ratio.toFixed(2)}:1, needs ${min}:1`);
      }
    }
  }
  assert.deepEqual(low, []);
});

const currentPalette = detectPalette(readFileSync(join(ROOT, PALETTE_FILES[0]), "utf8"));

test("the pages with marked colors match the palette the extension imports", () => {
  assert.ok(currentPalette !== null);
  const themes = readThemes(readFileSync(join(ROOT, paletteFile(currentPalette)), "utf8"));
  const pages = PALETTE_PAGES.filter((page) => existsSync(join(ROOT, page)));
  assert.ok(pages.length > 0, "the kit ships pages with marked colors");
  for (const page of pages) {
    const source = readFileSync(join(ROOT, page), "utf8");
    assert.ok(source.includes("/* palette"), `${page} has no marked colors`);
    const { changed } = recolor(source, themes);
    assert.equal(
      changed,
      false,
      `${page} has colors from another palette: rerun the wizard with --palette ${currentPalette}`,
    );
  }
});
