/**
 * End-to-end tests against the built extension, for the flows that need no
 * external service. The backend is simulated by seeding the storage.local
 * keys the background writes, so the whole UI pipeline (storage, hooks,
 * surfaces) runs for real. A real Google sign-in needs a real account, so it
 * is left to manual QA.
 *
 * The suite builds with the checked-in placeholder config, so the background
 * boots unconfigured and the Account tab shows the connect-your-project
 * notice. The e2e script (package.json) pins the placeholders, so your real
 * .env cannot change that (shell env beats .env files in Vite).
 */
// module:billing:start
// A real payment runs in the backend's `pnpm test:lifecycle` (a Stripe test clock).
// module:billing:end
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  backgroundWorker,
  expect,
  expectBrowsingLeavesWorkerStopped,
  readStorage,
  seedStorage,
  stopServiceWorkers,
  test,
} from "./fixtures";
// module:billing:start
import {
  dismissWall,
  expectDemoActions,
  FREE_ACTION,
  MAYBE_LATER,
  modals,
  PREMIUM_BUTTON,
  SIGN_IN_WALL,
} from "./fixtures";
// module:billing:end

/** The "Connect your … project" notice the unconfigured build shows, on every backend stack. */
const CONNECT_NOTICE = /connect your \w+ project/i;

const PAID_USER = {
  user: {
    uid: "e2e-user",
    email: "e2e@extensionstart.test",
    displayName: "E2E User",
    photoURL: null,
    isAnonymous: false,
    emailVerified: true,
    providerIds: ["google.com"],
  },
  // module:billing:start
  entitlements: {
    paid: true,
    plan: "premium_monthly",
    status: "active",
    currentPeriodEnd: Date.now() + 30 * 86_400_000,
    cancelAtPeriodEnd: false,
    creditsRemaining: null,
    updatedAt: 1,
  },
  // module:billing:end
};

// module:billing:start
/** The plan picker dialog (components/PlanPicker.tsx). */
const PLAN_PICKER = /choose your plan/i;

/**
 * storage.local.prices as the background caches it from GET /billing/prices,
 * so the picker shows amounts without a backend. fetchedAt is now, so the
 * picker's refresh finds it fresh and fetches nothing.
 */
const CATALOG = {
  fetchedAt: Date.now(),
  prices: [
    {
      lookupKey: "premium_monthly",
      amount: 499,
      currency: "usd",
      interval: "month",
      intervalCount: 1,
      credits: null,
      monthlyCredits: null,
    },
    {
      lookupKey: "premium_yearly",
      amount: 3999,
      currency: "usd",
      interval: "year",
      intervalCount: 1,
      credits: null,
      monthlyCredits: null,
    },
    {
      lookupKey: "premium_lifetime",
      amount: 7900,
      currency: "usd",
      interval: null,
      intervalCount: 1,
      credits: null,
      monthlyCredits: null,
    },
  ],
};
// module:billing:end

test("popup renders the signed-out account surface", async ({
  context,
  extensionId,
  paywallRecipe, // module:billing
  signInFirst,
}) => {
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/popup.html`);
  await dismissWall(page, paywallRecipe === "first-run"); // module:billing
  await expect(page.getByRole("button", { name: PREMIUM_BUTTON })).toBeVisible(); // module:billing
  // Home, the product, opens first and works without an account.
  // "when-needed" (the default) shows the tabs, the account surface one click
  // away; "first-screen" makes that surface the page, with the product below
  // it. Unconfigured, that surface is the notice, not a sign-in form.
  if (!signInFirst) {
    await expect(page.getByRole("tab", { name: /settings/i })).toBeVisible();
    await page.getByRole("tab", { name: /account/i }).click();
  }
  await expect(page.getByRole("heading", { name: CONNECT_NOTICE })).toBeVisible();
  await expect(page.getByRole("link", { name: /setup guide/i })).toBeVisible();
});

// module:billing:start
test("paywall: a Pro feature chains to sign-in, dismiss hides it, the badge marks it locked", async ({
  context,
  extensionId,
  paywallRecipe,
}) => {
  test.skip(
    paywallRecipe === "trial" || paywallRecipe === "first-run" || paywallRecipe === "credits",
    "a running trial opens Pro features; first-run has the prompt up already; credits charge the premium action",
  );
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/popup.html`);
  await dismissWall(page);

  const button = page.getByRole("button", { name: PREMIUM_BUTTON });
  await expect(button.getByText(/^pro$/i)).toBeVisible();

  await button.click();
  const wall = modals(page, SIGN_IN_WALL);
  await expect(wall).toBeVisible();

  await wall.getByRole("button", { name: MAYBE_LATER }).click();
  await expect(wall).toBeHidden();
  // The dismissal is stored in the engine's state under the paywall it stood in front of.
  await expect
    .poll(async () => {
      const state = (await readStorage(context, "paywallState")) as
        { dismissedAt?: Record<string, number> } | undefined;
      return typeof state?.dismissedAt?.["pro"];
    })
    .toBe("number");
});

test("the demo actions follow the paywall recipe (count, line, lock)", async ({
  context,
  extensionId,
  paywallRecipe,
}) => {
  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${extensionId}/popup.html`);
  await dismissWall(popup);
  await expectDemoActions(popup, paywallRecipe);
});

test("a snackbar never covers a wall: one shows at a time, under the dialog", async ({
  context,
  extensionId,
  paywallRecipe,
}) => {
  test.skip(paywallRecipe !== "freemium", "spends the default allowance of 10 free uses on the demo action");
  const page = await context.newPage();
  await page.setViewportSize({ width: 360, height: 600 }); // the popup's size
  await page.goto(`chrome-extension://${extensionId}/popup.html`);
  await dismissWall(page);
  // Each use shows a snackbar, and the tenth use's wall follows.
  const action = page.getByRole("button", { name: FREE_ACTION });
  for (let i = 0; i < 10; i += 1) await action.click();
  const wall = modals(page, SIGN_IN_WALL);
  await expect(wall).toBeVisible();
  // One snackbar on screen, not ten stacked up the popup...
  const snackbar = page.locator('[role="dialog"][aria-modal="false"]').filter({ visible: true });
  await expect(snackbar).toHaveCount(1);
  // ...and it sits under the wall's backdrop, so the wall takes every click.
  const covered = await snackbar.evaluate((node) => {
    const box = node.getBoundingClientRect();
    const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
    return hit?.closest('[aria-modal="true"]') !== null && !node.contains(hit);
  });
  expect(covered).toBe(true);
  await wall.getByRole("button", { name: MAYBE_LATER }).click();
  await expect(wall).toBeHidden();
});

test("a signed-in user's paywall is the plan picker, the same dialog Account's Upgrade opens", async ({
  context,
  extensionId,
  paywallRecipe,
  signInFirst,
}) => {
  test.skip(paywallRecipe === "trial", "a running trial opens Pro features");
  test.skip(paywallRecipe === "credits", "the premium action costs a credit instead of a plan");
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/popup.html`);
  await dismissWall(page, paywallRecipe === "first-run");
  // Seed only after the background settles signed out (see seedSignedIn).
  if (!signInFirst) await page.getByRole("tab", { name: /account/i }).click();
  await expect(page.getByRole("heading", { name: CONNECT_NOTICE })).toBeVisible();
  await seedStorage(context, { user: PAID_USER.user, prices: CATALOG });
  await dismissWall(page);

  // A locked click opens the plans directly, headed by the reason.
  await page.getByRole("tab").first().click();
  await page.getByRole("button", { name: PREMIUM_BUTTON }).click();
  const wall = modals(page, /\bpro\b/i);
  await expect(wall.getByRole("radiogroup", { name: /plans/i })).toBeVisible();
  await expect(wall.getByRole("button", { name: /^close$/i })).toBeVisible();
  await wall.getByRole("button", { name: MAYBE_LATER }).click();
  await expect(wall).toBeHidden();

  // Account's Upgrade opens the same picker, with the same two ways out.
  await page.getByRole("tab", { name: /account/i }).click();
  await page.getByRole("button", { name: /^upgrade$/i }).click();
  const picker = modals(page, PLAN_PICKER);
  await expect(picker.getByRole("radiogroup", { name: /plans/i })).toBeVisible();
  await expect(picker.getByRole("button", { name: /^close$/i })).toBeVisible();
  await picker.getByRole("button", { name: MAYBE_LATER }).click();
  await expect(picker).toBeHidden();
});

// module:sidepanel:start
test("walls render on the sidepanel surface too (same decision everywhere)", async ({
  context,
  extensionId,
  paywallRecipe,
}) => {
  test.skip(
    paywallRecipe === "trial" || paywallRecipe === "credits",
    "a running trial opens Pro features; credits charge the premium action",
  );
  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${extensionId}/popup.html`);
  await dismissWall(popup, paywallRecipe === "first-run");
  await popup.getByRole("button", { name: PREMIUM_BUTTON }).click();
  await expect(modals(popup)).toBeVisible();

  const sidepanel = await context.newPage();
  await sidepanel.goto(`chrome-extension://${extensionId}/sidepanel.html`);
  await expect(modals(sidepanel, SIGN_IN_WALL)).toBeVisible();
});
// module:sidepanel:end

test("entitlement flip: paid state unlocks the open UI live", async ({
  context,
  extensionId,
  paywallRecipe,
  signInFirst,
}) => {
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/popup.html`);
  await dismissWall(page, paywallRecipe === "first-run");
  // Let auth settle signed out first (see seedSignedIn).
  if (!signInFirst) await page.getByRole("tab", { name: /account/i }).click();
  await expect(page.getByRole("heading", { name: CONNECT_NOTICE })).toBeVisible();

  // What a sign-in and a paid webhook produce: the open popup flips with no reload.
  await seedStorage(context, PAID_USER);

  await page.getByRole("tab", { name: /account/i }).click();
  await expect(page.getByText("E2E User")).toBeVisible();
  // The plan row: its status chip and the renewal date.
  await expect(page.getByText("Active", { exact: true })).toBeVisible();
  await expect(page.getByText(/^Renews /)).toBeVisible();
  await expect(page.getByRole("button", { name: /manage billing/i })).toBeVisible();

  // A paid user never sees a wall from the demo feature (back on Home),
  // unless it costs credits, which this one has not bought.
  if (paywallRecipe === "credits") return;
  await page.getByRole("tab").first().click();
  await page.getByRole("button", { name: PREMIUM_BUTTON }).click();
  await expect(modals(page)).toBeHidden();
});

test("the plans close by themselves once checkout turns the plan paid (a trial counts)", async ({
  context,
  extensionId,
  paywallRecipe,
  signInFirst,
}) => {
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/popup.html`);
  await dismissWall(page, paywallRecipe === "first-run");
  if (!signInFirst) await page.getByRole("tab", { name: /account/i }).click();
  await expect(page.getByRole("heading", { name: CONNECT_NOTICE })).toBeVisible();

  // Signed in on the free plan: Account's Upgrade opens the plans.
  await seedStorage(context, { user: PAID_USER.user, prices: CATALOG });
  await dismissWall(page);
  await page.getByRole("tab", { name: /account/i }).click();
  await page.getByRole("button", { name: /^upgrade$/i }).click();
  const picker = modals(page, PLAN_PICKER);
  await expect(picker.getByRole("radiogroup", { name: /plans/i })).toBeVisible();

  // Checkout ran in its own tab and the webhook wrote a trial. A side panel
  // stays open through all of it: the picker must not wait for a close.
  await seedStorage(context, { entitlements: { ...PAID_USER.entitlements, status: "trialing" } });
  await expect(picker).toBeHidden();
  await expect(page.getByText("Trial", { exact: true })).toBeVisible();
});

test("SW kill: paywall engine rehydrates and state survives", async ({ context, extensionId, paywallRecipe }) => {
  test.skip(
    paywallRecipe === "trial" || paywallRecipe === "first-run" || paywallRecipe === "credits",
    "a running trial opens Pro features; first-run has the prompt up already; credits charge the premium action",
  );
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/popup.html`);
  await dismissWall(page);

  type EngineState = { installedAt?: number; dismissedAt?: Record<string, number> } | undefined;
  const engineState = async () => (await readStorage(context, "paywallState")) as EngineState;

  // Raise and dismiss a wall, so the engine has stored state.
  await page.getByRole("button", { name: PREMIUM_BUTTON }).click();
  await page.getByRole("button", { name: MAYBE_LATER }).click();
  await expect.poll(async () => typeof (await engineState())?.dismissedAt?.["pro"]).toBe("number");
  const before = await engineState();

  await stopServiceWorkers(context);

  // The next message starts the worker again, and the engine reloads its
  // state from storage. A locked click always raises the wall again. An
  // engine that lost its state would stamp a new installedAt.
  await page.getByRole("button", { name: PREMIUM_BUTTON }).click();
  const wall = modals(page, SIGN_IN_WALL);
  await expect(wall).toBeVisible();
  await wall.getByRole("button", { name: MAYBE_LATER }).click();
  await expect
    .poll(async () => (await engineState())?.dismissedAt?.["pro"] ?? 0)
    .toBeGreaterThan(before?.dismissedAt?.["pro"] ?? Infinity);
  expect((await engineState())?.installedAt).toBe(before?.installedAt);
});
// module:billing:end

test("theme via the Settings tab: dark applies across surfaces and survives SW death", async ({
  context,
  extensionId,
  paywallRecipe, // module:billing
  signInFirst,
}) => {
  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${extensionId}/popup.html`);
  await dismissWall(popup, paywallRecipe === "first-run"); // module:billing
  // Let auth settle signed out (its first callback would wipe an earlier
  // seed), then sign a user in, so the tabs exist in every sign-in mode.
  if (!signInFirst) await popup.getByRole("tab", { name: /account/i }).click();
  await expect(popup.getByRole("heading", { name: CONNECT_NOTICE })).toBeVisible();
  await seedStorage(context, { user: PAID_USER.user });
  await dismissWall(popup); // module:billing

  await popup.getByRole("tab", { name: /settings/i }).click();
  await popup.getByRole("button", { name: /dark/i }).click();
  await expect(popup.locator("html")).toHaveClass(/dark/);

  await stopServiceWorkers(context);

  // module:sidepanel:start
  const sidepanel = await context.newPage();
  await sidepanel.goto(`chrome-extension://${extensionId}/sidepanel.html`);
  await expect(sidepanel.locator("html")).toHaveClass(/dark/);
  // module:sidepanel:end
});

// module:sidepanel:start
test("sidepanel surface renders", async ({
  context,
  extensionId,
  paywallRecipe, // module:billing
  signInFirst,
}) => {
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/sidepanel.html`);
  await dismissWall(page, paywallRecipe === "first-run"); // module:billing
  // The same hub as the popup.
  if (!signInFirst) await page.getByRole("tab", { name: /account/i }).click();
  await expect(page.getByRole("heading", { name: CONNECT_NOTICE })).toBeVisible();
});
// module:sidepanel:end

test("background schema version is stamped on install", async ({ context }) => {
  // The version defineMigrations stamps, read from its source, so a migration needs no edit here.
  const source = readFileSync(
    fileURLToPath(new URL("../entrypoints/background/migrations.ts", import.meta.url)),
    "utf8",
  );
  const version = Number(/^\s*version:\s*(\d+),/m.exec(source)?.[1]);
  expect(version).toBeGreaterThan(0);
  await backgroundWorker(context);
  await expect.poll(() => readStorage(context, "schemaVersion")).toBe(version);
});

test("first-run: install opens the website's welcome page, and no page without one", async ({ context }) => {
  // onInstalled fires when the unpacked extension loads. While
  // siteConfig.urls.welcome is empty, the extension opens no page at all.
  const site =
    /welcome:\s*"([^"]*)"/.exec(
      readFileSync(fileURLToPath(new URL("../site.config.ts", import.meta.url)), "utf8"),
    )?.[1] ?? "";
  await backgroundWorker(context);
  const opened = () =>
    context.pages().some((p) => p.url().startsWith(site ? new URL(site).origin : "chrome-extension://"));
  if (site) {
    await expect.poll(opened, { timeout: 10_000 }).toBe(true);
  } else {
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    expect(opened()).toBe(false);
  }
});

test("broadcast banner: renders, dismisses, and stays dismissed", async ({ context, extensionId }) => {
  await seedStorage(context, {
    broadcasts: [
      {
        id: "e2e-note",
        message: "Scheduled maintenance tonight",
        level: "warning",
        link: "https://extensionstart.com/status",
        activeFrom: null,
        activeUntil: null,
        minVersion: null,
      },
    ],
  });

  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/popup.html`);
  await dismissWall(page); // module:billing
  const banner = page.getByRole("status");
  await expect(banner).toContainText("Scheduled maintenance tonight");
  await expect(banner.getByRole("link")).toHaveAttribute("href", "https://extensionstart.com/status");

  await banner.getByRole("button", { name: /dismiss announcement/i }).click();
  await expect(banner).toBeHidden();

  // module:sidepanel:start
  // The dismissal is stored: a fresh surface stays clean.
  const again = await context.newPage();
  await again.goto(`chrome-extension://${extensionId}/sidepanel.html`);
  await expect(again.getByRole("status")).toBeHidden();
  // module:sidepanel:end
});

// module:billing:start
test('closing the popup is "Maybe later" for the wall it showed: the next open has no wall', async ({
  context,
  extensionId,
  paywallRecipe,
}) => {
  test.skip(
    paywallRecipe === "trial" || paywallRecipe === "first-run" || paywallRecipe === "credits",
    "a running trial opens Pro features; first-run has the prompt up already; credits charge the premium action",
  );
  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${extensionId}/popup.html`);
  await dismissWall(popup);
  await popup.getByRole("button", { name: PREMIUM_BUTTON }).click();
  await expect(modals(popup, SIGN_IN_WALL)).toBeVisible();

  // The popup closes with the wall up: the background sees the last hub port
  // go, and dismisses and clears the wall.
  await popup.close();
  await expect
    .poll(async () => {
      const state = (await readStorage(context, "paywallState")) as
        { dismissedAt?: Record<string, number> } | undefined;
      return typeof state?.dismissedAt?.["pro"];
    })
    .toBe("number");
  expect(await readStorage(context, "paywall")).toBeUndefined();

  const reopened = await context.newPage();
  await reopened.goto(`chrome-extension://${extensionId}/popup.html`);
  await expect(reopened.getByRole("button", { name: PREMIUM_BUTTON })).toBeVisible();
  await reopened.waitForTimeout(300);
  await expect(modals(reopened)).toHaveCount(0);
});
// module:billing:end

test("a stopped background stays stopped while the user browses", async ({ context, extensionId }) => {
  const stub = "<!doctype html><title>stub</title><main><p>stub page</p></main>";
  const page = await context.newPage();
  await page.route("https://anywhere.example/**", (route) => route.fulfill({ contentType: "text/html", body: stub }));
  await page.goto("https://anywhere.example/");
  // module:billing:start
  // module:sidepanel:start
  // An open side panel lets the worker stop: it does not reconnect where the
  // browser reports side panel closes (sidePanel.onClosed, Chrome 142).
  const sidepanel = await context.newPage();
  await sidepanel.goto(`chrome-extension://${extensionId}/sidepanel.html`);
  await expect(sidepanel.getByRole("button", { name: PREMIUM_BUTTON })).toBeVisible();
  // module:sidepanel:end
  // module:billing:end
  await expectBrowsingLeavesWorkerStopped(context, page, extensionId);
});

// module:billing:start
/**
 * Signed in on the free plan, with prices cached, back on Home. It seeds only
 * after the background settled signed out (the connect-your-project notice
 * shows): its first auth callback removes `user`, so a seed written earlier
 * would be wiped, as on a real worker start.
 */
async function seedSignedIn(
  page: import("@playwright/test").Page,
  context: import("@playwright/test").BrowserContext,
  signInFirst: boolean,
): Promise<void> {
  if (!signInFirst) await page.getByRole("tab", { name: /account/i }).click();
  await expect(page.getByRole("heading", { name: CONNECT_NOTICE })).toBeVisible();
  await seedStorage(context, { user: PAID_USER.user, prices: CATALOG });
  await dismissWall(page);
  await page.getByRole("tab").first().click();
}

test("a11y: arrow keys move through the tabs; the plan picker holds focus and closes on Escape", async ({
  context,
  extensionId,
  paywallRecipe,
  subscriptionCatalog,
  signInFirst,
}) => {
  test.skip(!subscriptionCatalog, "--billing-model rewrote the plan list this spec asserts");
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/popup.html`);
  await dismissWall(page, paywallRecipe === "first-run");
  if (!signInFirst) await page.getByRole("tab", { name: /account/i }).click();
  await expect(page.getByRole("heading", { name: CONNECT_NOTICE })).toBeVisible();
  // Signed in on the free plan, the Account tab's plan row offers Upgrade.
  await seedStorage(context, { user: PAID_USER.user, prices: CATALOG });
  await dismissWall(page);
  await page.getByRole("tab", { name: /account/i }).click();
  await page.keyboard.press("ArrowLeft");
  await expect(page.getByRole("tab").first()).toBeFocused();
  await page.keyboard.press("ArrowRight");
  const upgrade = page.getByRole("button", { name: /^upgrade$/i });
  await upgrade.click();
  const dialog = modals(page, PLAN_PICKER);
  await expect(dialog).toBeVisible();
  // Focus moves into the dialog, and Tab keeps it there.
  expect(await dialog.evaluate((node) => node.contains(document.activeElement))).toBe(true);
  for (let i = 0; i < 12; i++) await page.keyboard.press("Tab");
  expect(await dialog.evaluate((node) => node.contains(document.activeElement))).toBe(true);
  // Escape closes it and gives focus back to Upgrade; reopen for the rest.
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(upgrade).toBeFocused();
  await upgrade.click();
  await expect(dialog).toBeVisible();
  // The amounts are the provider's, rendered from the cache.
  await expect(page.getByRole("radio", { name: /monthly/i })).toHaveAccessibleName(/\$4\.99\/mo/);

  const monthly = page.getByRole("radio", { name: /monthly/i });
  await expect(monthly).toBeChecked();
  await expect(page.getByRole("radiogroup", { name: /plans/i })).toBeVisible();

  // Arrow keys move the selection through the radio group.
  await monthly.focus();
  await page.keyboard.press("ArrowDown");
  await expect(page.getByRole("radio", { name: /annual/i })).toBeChecked();
  await page.keyboard.press("ArrowDown");
  await expect(page.getByRole("radio", { name: /lifetime/i })).toBeChecked();
});

test("popup: a dialog taller than the popup sizes the document so the popup grows to fit it", async ({
  context,
  extensionId,
  paywallRecipe,
  subscriptionCatalog,
  signInFirst,
}) => {
  test.skip(!subscriptionCatalog, "--billing-model rewrote the plan list this spec measures");
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/popup.html`);
  await expect(page.getByRole("button", { name: PREMIUM_BUTTON })).toBeVisible();
  await dismissWall(page, paywallRecipe === "first-run");
  await seedSignedIn(page, context, signInFirst);

  // Chrome sizes a popup window to its document, which a fixed overlay does
  // not count toward. A tab does not resize, so the viewport stands in for
  // the popup at the document's natural height (the Home tab, shorter than
  // the plan list).
  const natural = await page.evaluate(() => Math.ceil(document.getElementById("root")!.getBoundingClientRect().height));
  await page.setViewportSize({ width: 360, height: natural });
  await page.getByRole("tab", { name: /account/i }).click();
  await page.getByRole("button", { name: /^upgrade$/i }).click();
  const picker = modals(page, PLAN_PICKER);
  await expect(picker).toBeVisible();

  // The dialog gives <html> its box's height (plus the overlay padding) as a
  // min-height, capped at the popup's 600px: the height the browser grows
  // the popup to.
  const box = await picker.locator(":scope > div").first().boundingBox();
  expect(box).not.toBeNull();
  const minHeight = await page.evaluate(() => parseInt(document.documentElement.style.minHeight, 10));
  expect(minHeight).toBeGreaterThanOrEqual(Math.floor(box!.height) + 32);
  expect(minHeight).toBeLessThanOrEqual(600);

  // The popup at that height shows the whole card, primary action included.
  await page.setViewportSize({ width: 360, height: minHeight });
  await expect(picker.getByRole("button", { name: /monthly|trial/i })).toBeInViewport({
    ratio: 1,
  });
  const grown = await picker.locator(":scope > div").first().boundingBox();
  expect(grown!.y).toBeGreaterThanOrEqual(0);
  expect(grown!.y + grown!.height).toBeLessThanOrEqual(minHeight);

  // Closing the dialog hands the height back.
  await picker.getByRole("button", { name: /^close$/i }).click();
  await expect(picker).toBeHidden();
  expect(await page.evaluate(() => document.documentElement.style.minHeight)).toBe("");
});

test("popup: a dialog that grows refits the popup without a ResizeObserver loop", async ({
  context,
  extensionId,
  paywallRecipe,
  signInFirst,
}) => {
  const page = await context.newPage();
  // The browser reports the loop as an error event on the window, not as a
  // page error, so a listener added before the page loads collects it.
  await page.addInitScript(() => {
    const errors: string[] = [];
    Object.assign(window, { __errors: errors });
    window.addEventListener("error", (event) => errors.push(event.message));
  });
  await page.setViewportSize({ width: 360, height: 600 });
  await page.goto(`chrome-extension://${extensionId}/popup.html`);
  await expect(page.getByRole("button", { name: PREMIUM_BUTTON })).toBeVisible();
  await dismissWall(page, paywallRecipe === "first-run");
  await seedSignedIn(page, context, signInFirst);
  await page.getByRole("tab", { name: /account/i }).click();
  await page.getByRole("button", { name: /^upgrade$/i }).click();
  const picker = modals(page, PLAN_PICKER);
  await expect(picker).toBeVisible();
  const minHeight = () => page.evaluate(() => parseInt(document.documentElement.style.minHeight, 10));

  // The popup has grown to fit the dialog and the page behind it...
  const fitted = await page.evaluate(() =>
    Math.ceil(
      Math.max(
        parseInt(document.documentElement.style.minHeight, 10),
        document.getElementById("root")!.getBoundingClientRect().height,
      ),
    ),
  );
  await page.setViewportSize({ width: 360, height: fitted });
  // ...when the dialog grows past it. A block whose height follows its width
  // stands in for new content: the refit makes the document taller than the
  // viewport, a scrollbar narrows the box, the box gets shorter, and a second
  // resize in the same frame is the loop the browser reports.
  await picker
    .locator(":scope > div")
    .first()
    .evaluate((container) => {
      const block = document.createElement("div");
      block.style.aspectRatio = "2 / 1";
      container.append(block);
    });
  await expect.poll(minHeight).toBeGreaterThan(fitted);
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  expect(await page.evaluate(() => (window as unknown as { __errors: string[] }).__errors)).toEqual([]);
});
// module:billing:end
