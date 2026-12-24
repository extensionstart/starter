/**
 * Playwright fixtures for the built extension (.output/chrome-mv3). Each
 * test gets a fresh persistent context (a clean profile) with the extension
 * loaded; extensions need one, and headless works on the `chromium` channel
 * (new headless). `extensionId` comes from the background service worker.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test as base, chromium, type BrowserContext, type Locator, type Page, type Worker } from "@playwright/test";
// module:billing:start
import type { PaywallConfig } from "@extensionstart/paywall";
import { paywallConfig } from "../paywall.config";
// module:billing:end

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
   * The paywall recipe paywall.config.ts follows (the wizard rewrites it).
   * "trial": a no-card trial runs from install, so Pro features are open and
   * no wall fires. "first-run": the prompt is up on the first open (the
   * paid-only recipe). Specs that assert the default wall flow skip those.
   * The rest are told apart by the kinds of rules the features use, so the
   * answer holds for your own feature ids too.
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
    await use(recipeOf(paywallConfig));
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

// module:billing:start
/** The recipe a paywall config follows: its trial and prompt first, then the kinds of rules its features use. */
function recipeOf(config: PaywallConfig): ExtensionFixtures["paywallRecipe"] {
  if (config.trial && !config.trial.card) return "trial";
  if (config.prompt === "first-run") return "first-run";
  const rules = Object.values(config.features);
  if (rules.some((rule) => typeof rule === "object" && "per" in rule && rule.per === "day")) return "daily-limit";
  if (rules.some((rule) => typeof rule === "object" && "credits" in rule)) return "credits";
  if (rules.some((rule) => typeof rule === "object" && "free" in rule)) return "freemium";
  if (rules.includes("free")) return "manual";
  return "custom";
}
// module:billing:end

/**
 * The open dialogs (Modal: every wall, the plan picker). Match walls through
 * this, never `getByRole("dialog")` alone: a snackbar is a dialog too (Base
 * UI's Toast, aria-modal="false"), so a feature that shows one after its
 * work would count as an open wall.
 */
export function modals(page: Page, name?: RegExp): Locator {
  const modal = page.locator('[role="dialog"][aria-modal="true"]');
  return name ? modal.and(page.getByRole("dialog", { name })) : modal;
}

// module:billing:start
/** The demo feature's premium button (components/YourFeature.tsx, and the status card's). */
export const PREMIUM_BUTTON = /try a premium feature/i;

/** The demo feature's core button. */
export const FREE_ACTION = /free action/i;

/** The button that closes every wall and the plan picker. */
export const MAYBE_LATER = /maybe later/i;

/** The sign-in wall a signed-out user meets in front of a paywall. */
export const SIGN_IN_WALL = /sign in/i;

/**
 * Closes the wall covering the page with "Maybe later" (its backdrop
 * swallows clicks). With `expected` it waits for one: the paid-only recipe
 * opens a fresh profile on the first-run prompt. Otherwise it does nothing
 * while no wall is up.
 */
export async function dismissWall(page: Page, expected = false): Promise<void> {
  const later = page.getByRole("button", { name: MAYBE_LATER });
  if (!expected && !(await later.isVisible().catch(() => false))) return;
  await later.click();
  await expect(later).toBeHidden();
}

/**
 * The demo actions' state for the recipe in paywall.config.ts: the count
 * inside "Free action" and the lock both read the engine's snapshot, so a
 * recipe change can never leave either card stale.
 */
export async function expectDemoActions(page: Page, paywallRecipe: string): Promise<void> {
  const core = page.getByRole("button", { name: FREE_ACTION });
  const premium = page.getByRole("button", { name: PREMIUM_BUTTON });
  await expect(core).toBeVisible();
  switch (paywallRecipe) {
    case "freemium":
      await expect(core).toContainText("10/10");
      await expect(core.getByText(/^pro$/i)).toBeHidden();
      break;
    case "daily-limit":
      await expect(core).toContainText("5/5 today");
      break;
    case "credits":
      await expect(core).not.toContainText(/\d+\/\d+/);
      // The credit feature carries its cost instead of a lock.
      await expect(premium).toContainText(/1 credit/);
      break;
    case "manual":
      await expect(core).not.toContainText(/\d+\/\d+/);
      await expect(premium.getByText(/^pro$/i)).toBeVisible();
      break;
    case "first-run":
      // paid-only: the core action is Pro too, so it carries the lock.
      await expect(core.getByText(/^pro$/i)).toBeVisible();
      break;
    case "trial":
      // A running no-card trial locks nothing, so no lock anywhere.
      await expect(page.getByText(/^pro$/i)).toBeHidden();
      break;
    default:
      break;
  }
}
// module:billing:end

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

/**
 * Stops the extension's service worker, then browses `page` (which shows an
 * https://anywhere.example/ stub) the way a user does: page loads, a reload,
 * in-page navigation, a tab opened and closed. None of it matches the
 * extension's listeners, so the worker stays stopped. Its state is the one
 * Chrome reports (Playwright does not report a restart).
 */
export async function expectBrowsingLeavesWorkerStopped(
  context: BrowserContext,
  page: Page,
  extensionId: string,
): Promise<void> {
  const cdp = await context.newCDPSession(page);
  const states: string[] = [];
  cdp.on("ServiceWorker.workerVersionUpdated", ({ versions }) => {
    for (const version of versions) if (version.scriptURL.includes(extensionId)) states.push(version.runningStatus);
  });
  await cdp.send("ServiceWorker.enable");
  await page.waitForTimeout(500); // install-time work settles
  await cdp.send("ServiceWorker.stopAllWorkers");
  await expect.poll(() => states.at(-1)).toBe("stopped");

  await page.goto("https://anywhere.example/articles");
  await page.reload();
  await page.goto("https://anywhere.example/articles#comments");
  await page.goto("https://anywhere.example/about");
  const other = await context.newPage();
  await other.close();
  await page.waitForTimeout(1500);
  expect(states.at(-1)).toBe("stopped");
}

/** Writes chrome.storage.local from inside the extension (the background context). */
export async function seedStorage(context: BrowserContext, items: Record<string, unknown>): Promise<void> {
  const worker = await backgroundWorker(context);
  await worker.evaluate((data) => new Promise<void>((resolve) => chrome.storage.local.set(data, resolve)), items);
}

/**
 * Signs a user in on an extension page: stores what the background stores
 * after a sign-in. On every start the background first learns that nobody is
 * signed in (this build has no project) and removes a stored user. Its answer
 * to "signOut" comes after that, so the user written here stays.
 */
export async function seedSignedIn(page: Page, items: Record<string, unknown>): Promise<void> {
  await page.evaluate(() => chrome.runtime.sendMessage({ __coreExt: true, type: "signOut" }));
  await seedStorage(page.context(), items);
}

export async function readStorage(context: BrowserContext, key: string): Promise<unknown> {
  const worker = await backgroundWorker(context);
  return worker.evaluate(
    (k) => new Promise((resolve) => chrome.storage.local.get(k, (items) => resolve(items[k]))),
    key,
  );
}
