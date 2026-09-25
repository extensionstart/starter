/**
 * Renders the store-asset templates to pixel-exact PNGs with the Playwright
 * the e2e suite already installs (no new dependencies).
 *
 *   pnpm store-assets            # writes store-assets/out/*.png
 *
 * Every screenshot is templates/screenshot.html with the headline and
 * subline of its TARGETS entry, and store-assets/shots/<shot>.png in its
 * slot once that file exists. The name, description and paid plan name come
 * from site.config.ts. See store-assets/README.md.
 */
import { chromium } from "@playwright/test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import process from "node:process";

const ROOT = dirname(fileURLToPath(import.meta.url));
const OUT = join(ROOT, "out");
const SHOTS = join(ROOT, "shots");

/** The first `key: "value"` in site.config.ts. */
const siteConfigSource = readFileSync(join(ROOT, "../site.config.ts"), "utf8");
const siteField = (key) => new RegExp(`^\\s*${key}:\\s*"([^"]*)"`, "m").exec(siteConfigSource)?.[1] ?? "";
const SITE = { name: siteField("name"), description: siteField("description") };
const PAID = siteField("paidPlanName");

/** A 1280×800 screenshot. *Stars* mark the headline's accented words. */
const screenshot = (n, shot, headline, subline) => ({
  template: "screenshot.html",
  out: `screenshot-${n}-${shot}-1280x800.png`,
  width: 1280,
  height: 800,
  shot,
  headline,
  subline,
});

/** Store sizes: screenshots 1280×800 (CWS, Edge and AMO alike), small tile 440×280, marquee 1400×560. */
const TARGETS = [
  screenshot(1, "hero", `*${SITE.name}*`, SITE.description),
  screenshot(2, "auth", "Sign in with *one click*", "Google sign-in, or email and password."),
  screenshot(3, "paywall", `Go *${PAID}* when you're ready`, "Start free. Upgrade in one click when you need more."),
  screenshot(4, "onpage", "Works on *any page*", "Your plan and your free actions, in a card the page cannot restyle."),
  screenshot(5, "settings", "Make it *yours*", "Light and dark themes, settings and your account, in one place."),
  { template: "promo-tile-small.html", out: "promo-tile-small-440x280.png", width: 440, height: 280 },
  { template: "promo-marquee.html", out: "promo-marquee-1400x560.png", width: 1400, height: 560, shot: "hero" },
];

mkdirSync(OUT, { recursive: true });
const browser = await chromium.launch();

try {
  for (const target of TARGETS) {
    const page = await browser.newPage({
      viewport: { width: target.width, height: target.height },
      deviceScaleFactor: 1, // stores want exact pixel sizes
    });
    await page.goto(pathToFileURL(join(ROOT, "templates", target.template)).href);

    const shotPath = target.shot ? join(SHOTS, `${target.shot}.png`) : null;
    const image =
      shotPath && existsSync(shotPath) ? `data:image/png;base64,${readFileSync(shotPath).toString("base64")}` : null;
    await page.evaluate(
      ({ site, target, image }) => {
        for (const el of document.querySelectorAll("[data-site]")) el.textContent = site[el.dataset.site] ?? "";
        const h1 = document.querySelector(".copy h1");
        target.headline?.split("*").forEach((part, i) => {
          h1.append(i % 2 === 0 ? part : Object.assign(document.createElement("em"), { textContent: part }));
        });
        if (target.subline) document.querySelector(".copy p").textContent = target.subline;
        const slot = document.querySelector(".shot-slot");
        if (!slot) return;
        if (image === null) {
          slot.querySelector(".placeholder").textContent = `store-assets/shots/${target.shot}.png`;
          return;
        }
        const img = document.createElement("img");
        img.src = image;
        slot.classList.add("has-shot");
        slot.append(img);
      },
      { site: SITE, target, image },
    );

    await page.evaluate(() => document.fonts.ready); // Google Sans loaded
    await page.screenshot({ path: join(OUT, target.out) });
    await page.close();
    const art = target.shot ? `, ${image ? `shots/${target.shot}.png` : "placeholder"}` : "";
    console.log(`✔ ${target.out} (${target.width}×${target.height}${art})`);
  }
} finally {
  await browser.close();
}

console.log(`\nOutput: ${OUT}`);
process.exit(0);
