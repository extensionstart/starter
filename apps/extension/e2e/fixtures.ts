/**
 * Playwright fixtures for the BUILT extension (.output/chrome-mv3).
 * Each test gets a fresh persistent context (clean profile) with the
 * extension loaded; `extensionId` resolves from the background service
 * worker. Extensions require a persistent context; headless works with the
 * `chromium` channel (new headless).
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test as base, chromium, type BrowserContext, type Worker } from "@playwright/test";

const EXTENSION_PATH = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../.output/chrome-mv3");

/** Source file relative to this dir; "" when pruned (wizard configs vary). */
function readRepoFile(rel: string): string {
  try {
    return readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), rel), "utf8");
  } catch {
    return "";
  }
}

export interface ExtensionFixtures {
  context: BrowserContext;
  extensionId: string;
  /**
   * Paywall recipe read from paywall.config.ts (the wizard rewrites it).
   * "trial" = a no-card trial is running from install, so Pro features are
   * open and no wall can fire; "first-run" = the prompt is already up on
   * the first open (the paid-only recipe). Specs that assert the default
   * wall flow skip on those. "daily-limit", "credits" and "manual" are the
   * other wizard recipes, told apart by the demo features' rules, so the
   * demo card can be asserted per recipe.
   */
  paywallRecipe: "freemium" | "trial" | "first-run" | "daily-limit" | "credits" | "manual" | "custom";
  /**
   * True while site.config.ts still sells the default subscription catalog
   * (monthly/annual/lifetime). --billing-model rewrites change the plan
   * list, so specs asserting those exact plans skip.
   */
  subscriptionCatalog: boolean;
  /** True when site.config.ts makes the sign-in form the first screen (`auth.signIn: "first-screen"`). */
  signInFirst: boolean;
}

export const test = base.extend<ExtensionFixtures>({
  // eslint-disable-next-line no-empty-pattern
  context: async ({}, use) => {
    const context = await chromium.launchPersistentContext("", {
      channel: "chromium",
      // Scrollbars take up width here, as they do on Windows: Playwright's
      // headless default hides them, which hides every bug that only shows
      // when a scrollbar appears (the Modal's ResizeObserver loop was one).
      ignoreDefaultArgs: ["--hide-scrollbars"],
      args: [`--disable-extensions-except=${EXTENSION_PATH}`, `--load-extension=${EXTENSION_PATH}`],
    });
    await use(context);
    await context.close();
  },
  extensionId: async ({ context }, use) => {
    const worker = await backgroundWorker(context);
    await use(new URL(worker.url()).host);
  },
  // eslint-disable-next-line no-empty-pattern
  paywallRecipe: async ({}, use) => {
    const src = readRepoFile("../paywall.config.ts");
    if (src === "") return use("custom");
    // The config lines only: the header comment mentions `card: true` too.
    const trial = /^\s*trial:\s*(.+)$/m.exec(src)?.[1] ?? "";
    if (/days/.test(trial) && !/card:\s*true/.test(trial)) return use("trial");
    if (/^\s*prompt:\s*"first-run"/m.test(src)) return use("first-run");
    if (/"your-free-action":\s*\{\s*free:\s*\d+,\s*per:\s*"day"/.test(src)) return use("daily-limit");
    if (/"premium-demo":\s*\{\s*credits:/.test(src)) return use("credits");
    if (/"your-free-action":\s*"free"/.test(src)) return use("manual");
    await use("freemium");
  },
  // eslint-disable-next-line no-empty-pattern
  subscriptionCatalog: async ({}, use) => {
    await use(readRepoFile("../site.config.ts").includes("premium_yearly"));
  },
  // eslint-disable-next-line no-empty-pattern
  signInFirst: async ({}, use) => {
    await use(/signIn:\s*"first-screen"/.test(readRepoFile("../site.config.ts")));
  },
});

export const expect = test.expect;

export async function backgroundWorker(context: BrowserContext): Promise<Worker> {
  const existing = context.serviceWorkers();
  if (existing.length > 0) return existing[0]!;
  return context.waitForEvent("serviceworker");
}

/**
 * Kill the extension's service worker via CDP — the MV3 idle-death
 * simulation. Chrome revives it on the next event (message, storage read).
 */
export async function stopServiceWorkers(context: BrowserContext): Promise<void> {
  const page = await context.newPage();
  const client = await context.newCDPSession(page);
  await client.send("ServiceWorker.enable");
  await client.send("ServiceWorker.stopAllWorkers");
  await page.close();
}

/** Seed chrome.storage.local from inside the extension (background context). */
export async function seedStorage(context: BrowserContext, items: Record<string, unknown>): Promise<void> {
  const worker = await backgroundWorker(context);
  await worker.evaluate((data) => new Promise<void>((resolve) => chrome.storage.local.set(data, resolve)), items);
}

export async function readStorage(context: BrowserContext, key: string): Promise<unknown> {
  const worker = await backgroundWorker(context);
  return worker.evaluate(
    (k) => new Promise((resolve) => chrome.storage.local.get(k, (items) => resolve(items[k]))),
    key,
  );
}
