/**
 * Captures the real UI for the store screenshots, from the built extension
 * (`pnpm build` writes .output/chrome-mv3 with your .env):
 *
 *   pnpm build && pnpm store-assets:capture && pnpm store-assets
 *
 * writes into store-assets/shots/:
 *   page.png      your website's landing page, the page behind the popup
 *                 (the frame's address bar shows its address: `url` in
 *                 apps/site/src/site.ts)
 *   hero.png      the popup on its Home tab
 *   auth.png      the Account tab, signed out (the sign-in form)
 *   paywall.png   the plan picker with your provider's prices (billing only)
 *   settings.png  the Settings tab
 *   onpage.png    a page with the on-page demo's card (while the clone has it)
 *
 * Popup screens are captured at their real size (360 px wide, the height
 * Chrome would give them) and twice the pixels; generate.mjs hangs them
 * under the toolbar icon over page.png. The website comes from its build in
 * apps/site/dist when there is one (`pnpm --filter @extensionstart/site build`),
 * else from the live site. `--dark` captures the dark theme.
 */
/* global HTMLElement, chrome -- the evaluate callbacks run in the browser */
import { chromium } from "@playwright/test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { extname, join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import process from "node:process";
import { setTimeout } from "node:timers/promises";

const ROOT = dirname(fileURLToPath(import.meta.url));
const EXTENSION = join(ROOT, "../.output/chrome-mv3");
const SHOTS = join(ROOT, "shots");
const SITE_DIST = join(ROOT, "../../site/dist");
const dark = process.argv.includes("--dark");

/** The first `key: "value"` field of a config file, or "". */
const field = (path, key) =>
  existsSync(path) ? (new RegExp(`^\\s*${key}:\\s*"([^"]*)"`, "m").exec(readFileSync(path, "utf8"))?.[1] ?? "") : "";
const SITE_URL = field(join(ROOT, "../../site/src/site.ts"), "url");
const BILLING = existsSync(join(ROOT, "../paywall.config.ts"));
const ON_PAGE = existsSync(join(ROOT, "../entrypoints/content"));

if (!existsSync(join(EXTENSION, "manifest.json"))) {
  console.error("✖ No build in .output/chrome-mv3: run `pnpm build` first (it reads your .env).");
  process.exit(1);
}
if (!SITE_URL || /\bexample\.(com|org|net)\b/.test(SITE_URL)) {
  console.error(
    "✖ `url` in apps/site/src/site.ts is not your website yet (the Firebase step sets it, or set it by hand).",
  );
  process.exit(1);
}

const TYPES = {
  ".html": "text/html",
  ".css": "text/css",
  ".js": "text/javascript",
  ".svg": "image/svg+xml",
  ".webp": "image/webp",
  ".png": "image/png",
  ".woff2": "font/woff2",
  ".xml": "application/xml",
  ".txt": "text/plain",
};

/** Serves apps/site/dist under the site's own address, so the page needs no deploy. */
async function serveSite(context) {
  if (!existsSync(join(SITE_DIST, "index.html"))) return false;
  await context.route(`${SITE_URL}/**`, (route) => {
    let path = new URL(route.request().url()).pathname;
    if (path.endsWith("/")) path += "index.html";
    const file = join(SITE_DIST, decodeURIComponent(path));
    if (!file.startsWith(SITE_DIST) || !existsSync(file)) return route.fulfill({ status: 404, body: "" });
    const ext = extname(file);
    return route.fulfill({ contentType: TYPES[ext] ?? "application/octet-stream", body: readFileSync(file) });
  });
  return true;
}

mkdirSync(SHOTS, { recursive: true });
const context = await chromium.launchPersistentContext("", {
  channel: "chromium",
  colorScheme: dark ? "dark" : "light",
  deviceScaleFactor: 2,
  viewport: { width: 1280, height: 800 },
  args: [`--disable-extensions-except=${EXTENSION}`, `--load-extension=${EXTENSION}`],
});
const saved = [];
const skipped = [];
const save = (name, png) => {
  writeFileSync(join(SHOTS, `${name}.png`), png);
  saved.push(name);
};

try {
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
  const extensionId = new URL(worker.url()).host;
  const local = await serveSite(context);
  // Install opens the welcome page; the captures need only their own tabs.
  await setTimeout(1500);
  for (const page of context.pages()) await page.close();
  if (dark) await worker.evaluate(() => chrome.storage.local.set({ settings: { theme: "dark" } }));

  // The page behind the popup, without the on-page card.
  const site = await context.newPage();
  await site.goto(`${SITE_URL}/`, { waitUntil: "networkidle" });
  if (ON_PAGE) {
    await site
      .locator("extensionstart-ui")
      .waitFor({ state: "attached", timeout: 5000 })
      .catch(() => {});
    save("onpage", await site.screenshot());
  }
  await site.evaluate(() => document.querySelector("extensionstart-ui")?.remove());
  save("page", await site.screenshot());

  const popup = await context.newPage();
  await popup.setViewportSize({ width: 360, height: 600 });
  await popup.goto(`chrome-extension://${extensionId}/popup.html`);
  const later = popup.getByRole("button", { name: /maybe later/i });
  const dismiss = async () => {
    if (await later.isVisible({ timeout: 1500 }).catch(() => false)) await later.click();
  };
  const banner = popup.getByRole("button", { name: /dismiss announcement/i });
  if (await banner.isVisible({ timeout: 2000 }).catch(() => false)) await banner.click();
  await dismiss();
  const tab = (name) => popup.getByRole("tab", { name });

  /** The popup at the height Chrome would give it: its content, or what an open dialog asks for (Modal sets it on <html>). */
  const popupShot = async () => {
    await popup.mouse.move(0, 599);
    await popup.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
    await popup.waitForTimeout(400); // transitions settle
    const height = await popup.evaluate(() => {
      const content = document.getElementById("root").getBoundingClientRect().height;
      const dialog = parseInt(document.documentElement.style.minHeight || "0", 10);
      return Math.min(600, Math.ceil(Math.max(content, dialog)));
    });
    await popup.setViewportSize({ width: 360, height });
    await popup.waitForTimeout(200);
    const png = await popup.screenshot();
    await popup.setViewportSize({ width: 360, height: 600 });
    return png;
  };

  if (
    await tab(/home/i)
      .isVisible()
      .catch(() => false)
  )
    await tab(/home/i).click();
  save("hero", await popupShot());

  const account = tab(/account/i);
  const hasTabs = await account.isVisible().catch(() => false);
  if (hasTabs) await account.click();
  const signIn = popup.getByRole("button", { name: /continue with google|sign in|create account/i }).first();
  if (await signIn.isVisible({ timeout: 5000 }).catch(() => false)) save("auth", await popupShot());
  else skipped.push("auth (no sign-in form: is the backend configured in apps/extension/.env?)");

  if (BILLING && hasTabs) {
    // Signed in on the free plan, as the background writes it after a sign-in.
    // The plan picker then fetches your provider's prices from your API.
    await worker.evaluate(() =>
      chrome.storage.local.set({
        user: {
          uid: "store-shot",
          email: "alex@example.com",
          displayName: "Alex Rivera",
          photoURL: null,
          isAnonymous: false,
          emailVerified: true,
          providerIds: ["password"],
        },
      }),
    );
    await dismiss();
    await account.click();
    const upgrade = popup.getByRole("button", { name: /^upgrade$/i });
    if (await upgrade.isVisible({ timeout: 5000 }).catch(() => false)) {
      await upgrade.click();
      const priced = popup.getByRole("radio").filter({ hasText: /\d/ }).first();
      if (await priced.isVisible({ timeout: 10_000 }).catch(() => false)) save("paywall", await popupShot());
      else skipped.push("paywall (no prices: deploy the API and seed the products, the wizard's payments step)");
      await dismiss();
    } else {
      skipped.push("paywall (no Upgrade button: is WXT_PREMIUM=true in apps/extension/.env?)");
    }
  }

  if (hasTabs) {
    await tab(/settings/i).click();
    save("settings", await popupShot());
  }

  console.log(`✔ store-assets/shots/: ${saved.map((name) => `${name}.png`).join(", ")}`);
  console.log(`  website: ${local ? "apps/site/dist" : SITE_URL} · theme: ${dark ? "dark" : "light"}`);
  for (const note of skipped) console.log(`- skipped ${note}`);
  console.log("\nNext: pnpm store-assets");
} finally {
  await context.close();
}
process.exit(0);
