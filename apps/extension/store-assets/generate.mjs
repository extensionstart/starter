/**
 * Renders the store-asset templates to pixel-exact PNGs with the Playwright
 * the e2e suite already installs (no new dependencies).
 *
 *   pnpm store-assets            # writes store-assets/out/*.png
 *
 * Every screenshot is templates/screenshot.html with the headline and
 * subline of its TARGETS entry, and store-assets/shots/<shot>.png in its
 * browser frame once that file exists (`pnpm store-assets:capture` writes
 * them). A popup screen (an image narrower than 1000 px) hangs under the
 * toolbar icon at its real size, over shots/page.png; a wider image is a
 * whole page and fills the frame. The name, description and paid plan name
 * come from site.config.ts, the frame's address from `url` in
 * apps/site/src/site.ts. See store-assets/README.md.
 */
import { chromium } from "@playwright/test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import process from "node:process";

const ROOT = dirname(fileURLToPath(import.meta.url));
const OUT = join(ROOT, "out");
const SHOTS = join(ROOT, "shots");

/** The first `key: "value"` field of a config file, or "". */
const field = (path, key) =>
  existsSync(path) ? (new RegExp(`^\\s*${key}:\\s*"([^"]*)"`, "m").exec(readFileSync(path, "utf8"))?.[1] ?? "") : "";
const SITE_CONFIG = join(ROOT, "../site.config.ts");
const SITE_URL = field(join(ROOT, "../../site/src/site.ts"), "url");
const SITE = {
  name: field(SITE_CONFIG, "name"),
  description: field(SITE_CONFIG, "description"),
  address: SITE_URL.replace(/^https?:\/\//, "").replace(/\/+$/, ""),
};
const PAID = field(SITE_CONFIG, "paidPlanName");
const BILLING = existsSync(join(ROOT, "../paywall.config.ts"));
const ON_PAGE = existsSync(join(ROOT, "../entrypoints/content"));

/**
 * The marquee's chips: real, shipped features of this extension. Replace
 * them with your product's own.
 */
const CHIPS = [
  "One-click sign-in",
  ...(BILLING ? ["A free plan, upgrade anytime"] : []),
  ...(ON_PAGE ? ["Works on any page"] : []),
  "Light & dark themes",
];

/** A 1280×800 screenshot. *Stars* mark the headline's accented words. */
const screenshot = (shot, headline, subline) => ({
  template: "screenshot.html",
  width: 1280,
  height: 800,
  shot,
  headline,
  subline,
});

/**
 * Store sizes: screenshots 1280×800 (CWS, Edge and AMO alike), small tile
 * 440×280, marquee 1400×560. The paywall screen needs billing, the on-page
 * one the on-page demo.
 */
const SCREENSHOTS = [
  screenshot("hero", `*${SITE.name}*`, SITE.description),
  screenshot("auth", "Sign in with *one click*", "Google sign-in, or email and password."),
  ...(BILLING
    ? [screenshot("paywall", `Go *${PAID}* when you're ready`, "Start free. Upgrade in one click when you need more.")]
    : []),
  ...(ON_PAGE
    ? [
        screenshot(
          "onpage",
          "Works on *any page*",
          "Your plan and your free actions, in a card the page cannot restyle.",
        ),
      ]
    : []),
  screenshot("settings", "Make it *yours*", "Light and dark themes, settings and your account, in one place."),
];
const TARGETS = [
  ...SCREENSHOTS.map((target, i) => ({ ...target, out: `screenshot-${i + 1}-${target.shot}-1280x800.png` })),
  { template: "promo-tile-small.html", out: "promo-tile-small-440x280.png", width: 440, height: 280 },
  { template: "promo-marquee.html", out: "promo-marquee-1400x560.png", width: 1400, height: 560, shot: "hero" },
];

/** A shot as a data URL and its pixel width (from the PNG header), or null while the file is missing. */
function readShot(name) {
  const path = join(SHOTS, `${name}.png`);
  if (!existsSync(path)) return null;
  const png = readFileSync(path);
  return { src: `data:image/png;base64,${png.toString("base64")}`, width: png.readUInt32BE(16) };
}
const PAGE = readShot("page");

mkdirSync(OUT, { recursive: true });
const browser = await chromium.launch();

try {
  for (const target of TARGETS) {
    const page = await browser.newPage({
      viewport: { width: target.width, height: target.height },
      deviceScaleFactor: 1, // stores want exact pixel sizes
    });
    await page.goto(pathToFileURL(join(ROOT, "templates", target.template)).href);

    const shot = target.shot ? readShot(target.shot) : null;
    const popup = shot !== null && shot.width < 1000;
    await page.evaluate(
      ({ site, chips, target, shot, popup, behind }) => {
        for (const el of document.querySelectorAll("[data-site]")) el.textContent = site[el.dataset.site] ?? "";
        const list = document.querySelector(".chips");
        for (const chip of list ? chips : [])
          list.append(Object.assign(document.createElement("span"), { textContent: chip }));
        const h1 = document.querySelector(".copy h1");
        target.headline?.split("*").forEach((part, i) => {
          h1.append(i % 2 === 0 ? part : Object.assign(document.createElement("em"), { textContent: part }));
        });
        if (target.subline) document.querySelector(".copy p").textContent = target.subline;
        const slot = document.querySelector(".shot-slot");
        if (!slot) return;
        if (shot === null) {
          slot.querySelector(".placeholder").textContent = `store-assets/shots/${target.shot}.png`;
          return;
        }
        slot.classList.add("has-shot");
        if (popup) {
          slot.classList.add("has-popup");
          if (behind) slot.style.backgroundImage = `url("${behind}")`;
        }
        slot.append(
          Object.assign(document.createElement("img"), { src: shot.src, className: popup ? "popup" : "page" }),
        );
      },
      { site: SITE, chips: CHIPS, target, shot, popup, behind: PAGE?.src ?? null },
    );

    await page.evaluate(() => document.fonts.ready); // Google Sans loaded
    await page.screenshot({ path: join(OUT, target.out) });
    await page.close();
    const art = target.shot
      ? `, ${shot ? `shots/${target.shot}.png${popup ? (PAGE ? " over shots/page.png" : " (no shots/page.png)") : ""}` : "placeholder"}`
      : "";
    console.log(`✔ ${target.out} (${target.width}×${target.height}${art})`);
  }
} finally {
  await browser.close();
}

console.log(`\nOutput: ${OUT}`);
process.exit(0);
