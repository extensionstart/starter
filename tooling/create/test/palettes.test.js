import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  applyPalette,
  detectPalette,
  hex,
  PALETTE_FILES,
  PALETTE_PAGES,
  paletteFile,
  PALETTES,
  readThemes,
  recolor,
  recolorEmbedded,
  resolveColor,
  stackThemes,
} from "../lib/palettes.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const PALETTE_DIR = join(ROOT, "packages/ui/palettes");

const CSS = `@import "tailwindcss";
/* The color palette. */
@import "../../../packages/ui/palettes/ember.css";

@source "../../../packages/ui/src";
`;

test("detectPalette reads the palette a stylesheet imports", () => {
  assert.equal(detectPalette(CSS), "ember");
  assert.equal(detectPalette('@import "tailwindcss";\n'), null);
});

test("applyPalette rewrites the import line and nothing else", () => {
  const { output, changed } = applyPalette(CSS, "violet");
  assert.equal(changed, true);
  assert.equal(output, CSS.replace("palettes/ember.css", "palettes/violet.css"));
  assert.equal(applyPalette(output, "violet").changed, false, "a second run changes nothing");
  assert.equal(
    applyPalette(CSS, "acme").output,
    CSS.replace("palettes/ember.css", "palettes/acme.css"),
    "a buyer's own",
  );
  assert.throws(() => applyPalette(CSS, "Acme!"), /"Acme!"/);
  assert.throws(() => applyPalette('@import "tailwindcss";\n', "blue"), /palette import/);
});

test("every palette the wizard offers is a file in packages/ui/palettes", () => {
  // The folder may hold more: a buyer's own palette sits next to the kit's.
  for (const id of Object.keys(PALETTES)) assert.ok(existsSync(join(PALETTE_DIR, `${id}.css`)), `${id}.css`);
});

test("the extension and the website each import a palette that exists", () => {
  for (const file of PALETTE_FILES) {
    const path = join(ROOT, file);
    if (!existsSync(path)) continue; // the website is an optional module
    const palette = detectPalette(readFileSync(path, "utf8"));
    assert.ok(palette !== null, `${file} imports no palette`);
    assert.ok(existsSync(join(PALETTE_DIR, `${palette}.css`)), `${file} imports ${palette}.css, which is missing`);
  }
});

/* ---------------- contrast ---------------- */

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
  ["muted-foreground", "background", 4.5],
  ["muted-foreground", "card", 4.5],
  ["primary", "background", 4.5],
  ["primary", "card", 4.5],
  ["brand-foreground", "brand", 4.5],
  ["secondary-foreground", "secondary", 4.5],
  ["destructive", "background", 4.5],
  ["input", "background", 3],
  // The pages with marked colors: eyebrows and links.
  ["accent-800", "neutral-50", 4.5, "light"],
  ["accent-400", "neutral-950", 4.5, "dark"],
]);

// Every palette in the folder, a buyer's own included, under the kit's
// gray and status roles (assets/tailwind.css), as the cascade stacks them.
const kit = readThemes(readFileSync(join(ROOT, "apps/extension/assets/tailwind.css"), "utf8"));
const palettes = readdirSync(PALETTE_DIR)
  .filter((file) => file.endsWith(".css"))
  .map((file) => ({
    name: file.slice(0, -".css".length),
    themes: readThemes(readFileSync(join(PALETTE_DIR, file), "utf8")),
  }));

for (const { name, themes } of palettes) {
  test(`palette ${name}: text, the button label and the selected row read in both themes`, () => {
    const low = [];
    for (const theme of /** @type {const} */ (["light", "dark"])) {
      const vars = stackThemes(themes, kit)[theme];
      for (const [text, surface, min, only] of PAIRS) {
        if (only && only !== theme) continue;
        const ratio = contrast(
          resolveColor(`var(--color-${text})`, vars),
          resolveColor(`var(--color-${surface})`, vars),
        );
        if (ratio < min) low.push(`${theme}: ${text} on ${surface} is ${ratio.toFixed(2)}:1, needs ${min}:1`);
      }
    }
    assert.deepEqual(low, []);
  });
}

test("the contrast check catches a label that does not read", () => {
  const bad = readThemes(`@theme { --color-brand: #ff8a00; --color-brand-foreground: #fff; }`);
  assert.ok(
    contrast(resolveColor("var(--color-brand-foreground)", bad.light), resolveColor("var(--color-brand)", bad.light)) <
      4.5,
  );
});

/* ---------------- marked colors ---------------- */

const PALETTE = readThemes(`
@theme {
  --color-neutral-50: oklch(0.985 0.002 262);
  --color-accent-500: #2b7fff;
  --color-accent-700: oklch(48.8% 0.243 264.376);
  --color-accent-950: #162456;
  --color-accent-ink: color-mix(in oklab, var(--color-accent-700), var(--color-accent-950) 35%);
  --color-brand: var(--color-accent-700);
}
@layer base {
  .dark {
    --color-brand: var(--color-neutral-50);
  }
}
`);

test("recolor writes each marked value from the palette, as the palette writes it", () => {
  const page = [
    "  --bg: oklch(0.985 0.002 85); /* palette: neutral-50 */",
    "  --glow: rgba(255, 138, 0, 0.1); /* palette: accent-500 / 10% */",
    "  --link: #dd2c00; /* palette: accent-ink */",
    "  --grain: 0.035;",
    "  .mark { --a: #fff; /* palette: accent-500 */ --b: #fff; /* palette: brand */ }",
    "  --accent: #ff8a00; /* palette dark: brand */",
  ].join("\n");
  const { output, changed } = recolor(page, PALETTE);
  assert.equal(changed, true);
  const lines = output.split("\n");
  assert.equal(lines[0], "  --bg: oklch(0.985 0.002 262); /* palette: neutral-50 */", "a literal is copied as written");
  assert.equal(lines[1], "  --glow: rgba(43, 127, 255, 0.1); /* palette: accent-500 / 10% */", "an alpha becomes rgba");
  assert.match(lines[2], /^ {2}--link: #[0-9a-f]{6}; \/\* palette: accent-ink \*\/$/, "a color-mix becomes a hex");
  assert.equal(lines[3], "  --grain: 0.035;", "unmarked values stay");
  assert.equal(
    lines[4],
    "  .mark { --a: #2b7fff; /* palette: accent-500 */ --b: oklch(48.8% 0.243 264.376); /* palette: brand */ }",
  );
  assert.equal(lines[5], "  --accent: oklch(0.985 0.002 262); /* palette dark: brand */", "dark reads the .dark rule");
  assert.equal(recolor(output, PALETTE).changed, false, "a second run changes nothing");
  assert.throws(() => recolor("  --x: #000; /* palette: accent-300 */", PALETTE), /--color-accent-300/);
  assert.throws(
    () => recolor("  --x: #000 /* palette: accent-500 */;", PALETTE),
    /--x: #000/,
    "a mark the wizard cannot read",
  );
});

test("recolorEmbedded rewrites the pages inside a generated module, and nothing else", () => {
  const html = "<style>\n  --glow: rgba(255, 138, 0, 0.1); /* palette: accent-500 / 10% */\n</style>\n";
  const module = `// header\nexport const RETURN_PAGES = {\n  success: ${JSON.stringify(html)},\n};\n`;
  const { output } = recolorEmbedded(module, PALETTE);
  assert.equal(output, module.replace(JSON.stringify(html), JSON.stringify(recolor(html, PALETTE).output)));
});

const currentPalette = detectPalette(readFileSync(join(ROOT, PALETTE_FILES[0]), "utf8"));

test("the pages with marked colors match the palette the extension imports", () => {
  assert.ok(currentPalette !== null);
  const themes = readThemes(readFileSync(join(ROOT, paletteFile(currentPalette)), "utf8"));
  const pages = PALETTE_PAGES.filter((page) => existsSync(join(ROOT, page.path)));
  assert.ok(pages.length > 0, "the kit ships pages with marked colors");
  for (const page of pages) {
    const source = readFileSync(join(ROOT, page.path), "utf8");
    assert.ok(source.includes("/* palette"), `${page.path} has no marked colors`);
    const { changed } = (page.embedded ? recolorEmbedded : recolor)(source, themes);
    assert.equal(
      changed,
      false,
      `${page.path} has colors from another palette: rerun the wizard with --palette ${currentPalette}`,
    );
  }
});

test("every palette in the folder can recolor every page, and the generated copies follow their sources", () => {
  const pages = PALETTE_PAGES.filter((page) => existsSync(join(ROOT, page.path)));
  const embedded = pages.find((page) => page.embedded);
  for (const { name: palette, themes } of palettes) {
    const out = Object.fromEntries(
      pages.map((page) => [
        page.path,
        (page.embedded ? recolorEmbedded : recolor)(readFileSync(join(ROOT, page.path), "utf8"), themes).output,
      ]),
    );
    const css = out["backend/firebase-hosting/public/page.css"];
    if (!embedded || css === undefined) continue;
    // The Supabase copies stay what backend/supabase/scripts/sync-core.mjs would generate from the recolored
    // sources: each return page with the recolored page.css inlined.
    for (const [name, html] of [...out[embedded.path].matchAll(/^\s+([a-z]+): (".*"),$/gm)].map((m) => [
      m[1],
      JSON.parse(m[2]),
    ])) {
      const source = readFileSync(join(ROOT, `backend/firebase-hosting/public/${name}.html`), "utf8");
      const inlined = source.replace('<link rel="stylesheet" href="/page.css" />', () => `<style>\n${css}</style>`);
      assert.equal(html, inlined, `${palette}: ${name}`);
    }
  }
});
