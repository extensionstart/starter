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
import { backgroundWorker, expect, readStorage, seedStorage, stopServiceWorkers, test } from "./fixtures";

/** The "Connect your … project" notice the unconfigured build shows, on every backend stack. */
const CONNECT_NOTICE = /connect your \w+ project/i;

// module:billing:start
/** The demo feature's premium button (components/YourFeature.tsx, the status card). */
const PREMIUM_BUTTON = /try a premium feature/i;

/** The button that closes every wall and the plan picker. */
const MAYBE_LATER = /maybe later/i;

/**
 * Closes the wall covering the page with "Maybe later" (its backdrop
 * swallows clicks). With `expected` it waits for one: the paid-only recipe
 * opens a fresh profile on the first-run prompt. Otherwise it does nothing
 * while no wall is up.
 */
async function dismissWall(page: import("@playwright/test").Page, expected = false): Promise<void> {
  const later = page.getByRole("button", { name: MAYBE_LATER });
  if (!expected && !(await later.isVisible().catch(() => false))) return;
  await later.click();
  await expect(later).toBeHidden();
}
// module:billing:end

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
      amount: 9900,
      currency: "usd",
      interval: null,
      intervalCount: 1,
      credits: null,
      monthlyCredits: null,
    },
  ],
};

/** The sign-in wall a signed-out user meets in front of a paywall. */
const SIGN_IN_WALL = /sign in/i;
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
  const wall = page.getByRole("dialog", { name: SIGN_IN_WALL });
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

/**
 * The demo actions' state for the recipe in paywall.config.ts: the count and
 * progress line inside "Free action" and the lock both read the engine's
 * snapshot, so a recipe change can never leave either card stale.
 */
async function expectDemoActions(page: import("@playwright/test").Page, paywallRecipe: string): Promise<void> {
  const core = page.getByRole("button", { name: /free action/i });
  const premium = page.getByRole("button", { name: PREMIUM_BUTTON });
  await expect(core).toBeVisible();
  switch (paywallRecipe) {
    case "freemium":
      await expect(core).toContainText("10/10");
      await expect(core.getByRole("progressbar")).toBeVisible();
      await expect(core.getByText(/^pro$/i)).toBeHidden();
      break;
    case "daily-limit":
      await expect(core).toContainText("5/5 today");
      await expect(core.getByRole("progressbar")).toBeVisible();
      break;
    case "credits":
      await expect(core).not.toContainText(/\d+\/\d+/);
      await expect(page.getByRole("progressbar")).toHaveCount(0);
      // The credit feature carries its cost instead of a lock.
      await expect(premium).toContainText(/1 credit/);
      break;
    case "manual":
      await expect(core).not.toContainText(/\d+\/\d+/);
      await expect(page.getByRole("progressbar")).toHaveCount(0);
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

test("the demo actions follow the paywall recipe (count, line, lock) in the popup and on the page", async ({
  context,
  extensionId,
  paywallRecipe,
}) => {
  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${extensionId}/popup.html`);
  await dismissWall(popup);
  await expectDemoActions(popup, paywallRecipe);
  await popup.close();

  // The on-page status card carries the same two actions in the same states.
  const page = await context.newPage();
  await page.route("https://anywhere.example/**", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: "<!doctype html><title>stub</title><main><p>stub page</p></main>",
    }),
  );
  await page.goto("https://anywhere.example/");
  await expect(page.getByRole("button", { name: /free action/i })).toBeVisible();
  await dismissWall(page);
  await expectDemoActions(page, paywallRecipe);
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
  const wall = page.getByRole("dialog", { name: /\bpro\b/i });
  await expect(wall.getByRole("radiogroup", { name: /plans/i })).toBeVisible();
  await expect(wall.getByRole("button", { name: /^close$/i })).toBeVisible();
  await wall.getByRole("button", { name: MAYBE_LATER }).click();
  await expect(wall).toBeHidden();

  // Account's Upgrade opens the same picker, with the same two ways out.
  await page.getByRole("tab", { name: /account/i }).click();
  await page.getByRole("button", { name: /^upgrade$/i }).click();
  const picker = page.getByRole("dialog", { name: PLAN_PICKER });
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
  await expect(popup.getByRole("dialog")).toBeVisible();

  const sidepanel = await context.newPage();
  await sidepanel.goto(`chrome-extension://${extensionId}/sidepanel.html`);
  await expect(sidepanel.getByRole("dialog", { name: SIGN_IN_WALL })).toBeVisible();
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

  // A paid user never sees a wall from the demo feature (back on Home).
  await page.getByRole("tab").first().click();
  await page.getByRole("button", { name: PREMIUM_BUTTON }).click();
  await expect(page.getByRole("dialog")).toBeHidden();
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
  const picker = page.getByRole("dialog", { name: PLAN_PICKER });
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
  const wall = page.getByRole("dialog", { name: SIGN_IN_WALL });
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
  await popup.getByRole("radio", { name: /dark/i }).click();
  await expect(popup.locator("html")).toHaveClass(/dark/);

  await stopServiceWorkers(context);

  // module:sidepanel:start
  const sidepanel = await context.newPage();
  await sidepanel.goto(`chrome-extension://${extensionId}/sidepanel.html`);
  await expect(sidepanel.locator("html")).toHaveClass(/dark/);
  // module:sidepanel:end

  // module:billing:start
  // The on-page card too: the color roles must take their dark values on the
  // shadow wrapper, not the light ones resolved on the host. The card's
  // background, drawn to a canvas pixel, is dark.
  const web = await context.newPage();
  await web.route("https://themed.example/**", (route) =>
    route.fulfill({ contentType: "text/html", body: "<!doctype html><title>Themed</title><p>A page.</p>" }),
  );
  await web.goto("https://themed.example/");
  const hide = web.getByRole("button", { name: /hide status card/i });
  await expect(hide).toBeVisible();
  const luminance = await hide.evaluate((button) => {
    let box = button.parentElement;
    while (box && getComputedStyle(box).backgroundColor === "rgba(0, 0, 0, 0)") box = box.parentElement;
    const ctx = document.createElement("canvas").getContext("2d")!;
    ctx.fillStyle = box ? getComputedStyle(box).backgroundColor : "white";
    ctx.fillRect(0, 0, 1, 1);
    const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
    return (0.2126 * r! + 0.7152 * g! + 0.0722 * b!) / 255;
  });
  expect(luminance).toBeLessThan(0.3);
  // module:billing:end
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
  await backgroundWorker(context);
  await expect.poll(() => readStorage(context, "schemaVersion")).toBe(1);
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

const HOSTILE_HTML = `<!doctype html><html><head><style>
  html { font-size: 32px !important; }
  * { all: revert !important; }
  p { letter-spacing: 3px; font-family: cursive; }
  #cover { position: fixed !important; inset: 0 !important; z-index: 2147483647 !important; }
</style></head><body>
  <main><p>The quick brown fox jumps over the lazy dog on a hostile page.</p></main>
</body></html>`;

test("shadow UI on a hostile page: the status card keeps its size and can be hidden", async ({ context }) => {
  const page = await context.newPage();
  await page.route("https://hostile.example/**", (route) =>
    route.fulfill({ contentType: "text/html", body: HOSTILE_HTML }),
  );
  await page.goto("https://hostile.example/");

  const host = page.locator("extensionstart-ui");
  await expect(host).toBeAttached();

  // A layer the page adds after the mount, at the maximum z-index, would win
  // a z-index tie on DOM order; the host sits in the top layer instead.
  await page.evaluate(() => {
    const cover = document.createElement("div");
    cover.id = "cover";
    document.body.append(cover);
  });
  // The wrapper stays at 16px despite the page's 32px root font size.
  await expect
    .poll(() =>
      host.evaluate((el) => {
        const wrapper = el.shadowRoot?.querySelector("div");
        return wrapper ? getComputedStyle(wrapper).fontSize : null;
      }),
    )
    .toBe("16px");
  // WXT hoists Tailwind's @property and @font-face rules to the document:
  // they cannot register inside a shadow root.
  await expect(page.locator("style[wxt-shadow-root-document-styles]")).toBeAttached();

  // module:billing:start
  // The status card's button (text-sm) computes to 14px, not 28px: rem is
  // converted to px at build, so the page's root font size cannot scale it.
  const action = page.getByRole("button", { name: /free action/i });
  await expect(action).toBeVisible();
  expect(await action.evaluate((el) => getComputedStyle(el).fontSize)).toBe("14px");

  // Despite the cover, the card is the topmost thing at its own center, so
  // the click below reaches the button.
  const hideLabel = "Hide status card";
  const topmost = await page.evaluate((label) => {
    const el = document.querySelector("extensionstart-ui");
    const hide = el?.shadowRoot?.querySelector(`[aria-label="${label}"]`);
    if (!hide) return "no card";
    const box = hide.getBoundingClientRect();
    const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
    return hit?.tagName.toLowerCase() ?? "none";
  }, hideLabel);
  expect(topmost).toBe("extensionstart-ui");

  // The close control hides the card for this page view. (A first-run
  // prompt may already be up; it closes first.)
  await dismissWall(page);
  await page.getByRole("button", { name: hideLabel }).click();
  await expect(action).toBeHidden();
  // module:billing:end
});

// module:billing:start
test("walls stay where they were raised: hub walls never reach a page, page walls hide while the hub is open", async ({
  context,
  extensionId,
  paywallRecipe,
}) => {
  test.skip(paywallRecipe !== "freemium", "asserts the default allowance of 10 free uses on the demo action");
  const stub = "<!doctype html><title>stub</title><main><p>stub page</p></main>";
  const page = await context.newPage();
  await page.route("https://anywhere.example/**", (route) => route.fulfill({ contentType: "text/html", body: stub }));
  await page.goto("https://anywhere.example/");
  await expect(page.locator("extensionstart-ui")).toBeAttached();

  // A wall raised in the popup renders there and never on the page, whether
  // the popup is open or closed.
  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${extensionId}/popup.html`);
  await dismissWall(popup);
  await popup.getByRole("button", { name: PREMIUM_BUTTON }).click();
  await expect(popup.getByRole("dialog", { name: SIGN_IN_WALL })).toBeVisible();
  await page.waitForTimeout(500);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await popup.close();
  await page.waitForTimeout(500);
  await expect(page.getByRole("dialog")).toHaveCount(0);

  // A wall raised on the page renders on the page: the use that spends the
  // allowance runs and the sign-in wall follows it. The nine uses before it
  // raise nothing.
  const action = page.getByRole("button", { name: /free action/i });
  for (let i = 0; i < 9; i += 1) await action.click();
  await expect(action).toContainText("1/10");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await action.click();
  await expect(page.getByRole("dialog", { name: SIGN_IN_WALL })).toBeVisible();

  // module:sidepanel:start
  // ...and hides while a side panel is open, which shows that same wall.
  const sidepanel = await context.newPage();
  await sidepanel.goto(`chrome-extension://${extensionId}/sidepanel.html`);
  await expect(sidepanel.getByRole("dialog", { name: SIGN_IN_WALL })).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await sidepanel.close();
  await expect(page.getByRole("dialog", { name: SIGN_IN_WALL })).toBeVisible();
  // module:sidepanel:end

  // A page's wall leaves with its tab. Closing the tab starts nothing, so the
  // wall is still stored; the next popup never shows it, and drops it.
  await page.close();
  await new Promise((resolve) => setTimeout(resolve, 500));
  expect(await readStorage(context, "paywall")).toMatchObject({ origin: { kind: "tab" } });
  const reopened = await context.newPage();
  await reopened.goto(`chrome-extension://${extensionId}/popup.html`);
  await expect(reopened.getByRole("button", { name: PREMIUM_BUTTON })).toBeVisible();
  await expect.poll(() => readStorage(context, "paywall")).toBeUndefined();
  await expect(reopened.getByRole("dialog")).toHaveCount(0);
});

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
  await expect(popup.getByRole("dialog", { name: SIGN_IN_WALL })).toBeVisible();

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
  await expect(reopened.getByRole("dialog")).toHaveCount(0);
});
// module:billing:end

test("a stopped background stays stopped while the user browses", async ({ context, extensionId }) => {
  const stub = "<!doctype html><title>stub</title><main><p>stub page</p></main>";
  const page = await context.newPage();
  await page.route("https://anywhere.example/**", (route) => route.fulfill({ contentType: "text/html", body: stub }));
  await page.goto("https://anywhere.example/");
  await expect(page.locator("extensionstart-ui")).toBeAttached();
  // module:billing:start
  // module:sidepanel:start
  // An open side panel lets the worker stop: it does not reconnect where the
  // browser reports side panel closes (sidePanel.onClosed, Chrome 142).
  const sidepanel = await context.newPage();
  await sidepanel.goto(`chrome-extension://${extensionId}/sidepanel.html`);
  await expect(sidepanel.getByRole("button", { name: PREMIUM_BUTTON })).toBeVisible();
  // module:sidepanel:end
  // module:billing:end

  // The worker's state as Chrome reports it (Playwright does not report a restart).
  const cdp = await context.newCDPSession(page);
  const states: string[] = [];
  cdp.on("ServiceWorker.workerVersionUpdated", ({ versions }) => {
    for (const version of versions) if (version.scriptURL.includes(extensionId)) states.push(version.runningStatus);
  });
  await cdp.send("ServiceWorker.enable");
  await page.waitForTimeout(500); // install-time work settles
  await cdp.send("ServiceWorker.stopAllWorkers");
  await expect.poll(() => states.at(-1)).toBe("stopped");

  // Page loads, a reload, in-page navigation and closing a tab match none of
  // the extension's listeners, so none of them starts the worker.
  await page.goto("https://anywhere.example/articles");
  await page.reload();
  await page.goto("https://anywhere.example/articles#comments");
  await page.goto("https://anywhere.example/about");
  const other = await context.newPage();
  await other.close();
  await page.waitForTimeout(1500);
  expect(states.at(-1)).toBe("stopped");

  // module:billing:start
  // A checkout return page is what the navigation filter waits for.
  await page.goto("https://anywhere.example/success");
  await expect.poll(() => states.at(-1)).toBe("running");
  // module:billing:end
});

test("content script stays off the extension's own sign-in and billing pages", async ({ context }) => {
  // The content script's excludes reach the built manifest. (The stack's
  // hosted pages join the list once their origin is set.)
  const manifest = JSON.parse(
    readFileSync(fileURLToPath(new URL("../.output/chrome-mv3/manifest.json", import.meta.url)), "utf8"),
  ) as { content_scripts: Array<{ exclude_matches?: string[] }> };
  const excluded = manifest.content_scripts[0]?.exclude_matches ?? [];
  for (const pattern of [
    "*://accounts.google.com/*",
    "*://*.stripe.com/*",
    "*://*.polar.sh/*", // module:payments-polar
    "*://*.paddle.com/*", // module:payments-paddle
  ]) {
    expect(excluded).toContain(pattern);
  }

  // Chrome matches by URL, so a stubbed response is enough: the same page
  // mounts the shadow host on an ordinary origin and nothing on Google's.
  const stub = "<!doctype html><title>stub</title><main><p>stub page</p></main>";
  const page = await context.newPage();
  for (const origin of ["https://anywhere.example", "https://accounts.google.com"]) {
    await page.route(`${origin}/**`, (route) => route.fulfill({ contentType: "text/html", body: stub }));
  }
  await page.goto("https://anywhere.example/");
  await expect(page.locator("extensionstart-ui")).toBeAttached();

  await page.goto("https://accounts.google.com/");
  await page.waitForLoadState("load");
  // Injection at document_idle lands right after load; the short wait gives
  // the negative assertion meaning.
  await page.waitForTimeout(500);
  await expect(page.locator("extensionstart-ui")).toHaveCount(0);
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

test("a11y: the plan picker holds focus, closes on Escape, and its plans are keyboard radios", async ({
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
  const upgrade = page.getByRole("button", { name: /^upgrade$/i });
  await upgrade.click();
  const dialog = page.getByRole("dialog", { name: PLAN_PICKER });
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
  const picker = page.getByRole("dialog", { name: PLAN_PICKER });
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
  const picker = page.getByRole("dialog", { name: PLAN_PICKER });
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
