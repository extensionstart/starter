/**
 * Playwright fixtures for the built extension (.output/chrome-mv3). Each
 * test gets a fresh persistent context (a clean profile) with the extension
 * loaded; extensions need one, and headless works on the `chromium` channel
 * (new headless). `extensionId` comes from the background service worker.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test as base, chromium, type BrowserContext, type Worker } from "@playwright/test";

const EXTENSION_PATH = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../.output/chrome-mv3");

/** A source file, relative to this folder; "" when the wizard pruned it. */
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
  // module:billing:start
  /**
   * The paywall recipe, read from paywall.config.ts (the wizard rewrites it).
   * "trial": a no-card trial runs from install, so Pro features are open and
   * no wall fires. "first-run": the prompt is up on the first open (the
   * paid-only recipe). Specs that assert the default wall flow skip those.
   * "daily-limit", "credits" and "manual" are told apart by the demo
   * features' rules, so the demo card can be asserted per recipe.
   */
  paywallRecipe: "freemium" | "trial" | "first-run" | "daily-limit" | "credits" | "manual" | "custom";
  /**
   * True while site.config.ts still sells the default catalog (monthly,
   * annual, lifetime). The wizard's --billing-model changes the plan list,
   * and the specs that assert those exact plans then skip.
   */
  subscriptionCatalog: boolean;
  // module:billing:end
  /** True when site.config.ts makes the sign-in form the first screen (`auth.signIn: "first-screen"`). */
  signInFirst: boolean;
}

export const test = base.extend<ExtensionFixtures>({
  // eslint-disable-next-line no-empty-pattern
  context: async ({}, use) => {
    const context = await chromium.launchPersistentContext("", {
      channel: "chromium",
      // Scrollbars take up width here, as they do on Windows. Playwright's
      // headless default hides them, and with them every bug that only shows
      // when a scrollbar appears (like a ResizeObserver loop in Modal).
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
  // module:billing:start
  // eslint-disable-next-line no-empty-pattern
  paywallRecipe: async ({}, use) => {
    const src = readRepoFile("../paywall.config.ts");
    if (src === "") return use("custom");
    // The config line only: the header comment mentions `card: true` too.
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
  // module:billing:end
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
 * Stops the extension's service worker through CDP, as an idle MV3 worker
 * is stopped. Chrome starts it again on the next event (a message, say).
 */
export async function stopServiceWorkers(context: BrowserContext): Promise<void> {
  const page = await context.newPage();
  const client = await context.newCDPSession(page);
  await client.send("ServiceWorker.enable");
  await client.send("ServiceWorker.stopAllWorkers");
  await page.close();
}

/** Writes chrome.storage.local from inside the extension (the background context). */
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
