/**
 * The on-page demo (module on-page): the content script that renders the
 * status card and the page's walls on every https page. This file is the
 * module's own, so it goes with it: `pnpm create extstart --on-page no`
 * removes the content script, the card and these tests together.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  dismissWall,
  expect,
  expectBrowsingLeavesWorkerStopped,
  expectDemoActions,
  FREE_ACTION,
  modals,
  PREMIUM_BUTTON,
  readStorage,
  seedStorage,
  SIGN_IN_WALL,
  test,
} from "./fixtures";

/** A blank https page the content script mounts on. */
const STUB = "<!doctype html><title>stub</title><main><p>stub page</p></main>";

async function openStub(context: import("@playwright/test").BrowserContext, origin = "https://anywhere.example") {
  const page = await context.newPage();
  await page.route(`${origin}/**`, (route) => route.fulfill({ contentType: "text/html", body: STUB }));
  await page.goto(`${origin}/`);
  return page;
}

test("the status card carries the demo actions in the states the popup shows", async ({ context, paywallRecipe }) => {
  const page = await openStub(context);
  await expect(page.getByRole("button", { name: FREE_ACTION })).toBeVisible();
  await dismissWall(page);
  await expectDemoActions(page, paywallRecipe);
});

test("the status card takes the theme chosen in Settings", async ({ context, extensionId }) => {
  // The color roles must take their dark values on the shadow wrapper, not
  // the light ones resolved on the host. The card's background, drawn to a
  // canvas pixel, is dark.
  await seedStorage(context, { settings: { theme: "dark" } });
  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${extensionId}/popup.html`);
  await expect(popup.locator("html")).toHaveClass(/dark/);
  const web = await openStub(context, "https://themed.example");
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
        const wrapper = el.shadowRoot?.querySelector("div.font-sans");
        return wrapper ? getComputedStyle(wrapper).fontSize : null;
      }),
    )
    .toBe("16px");
  // WXT hoists Tailwind's @property and @font-face rules to the document:
  // they cannot register inside a shadow root.
  await expect(page.locator("style[wxt-shadow-root-document-styles]")).toBeAttached();

  // The status card's button (text-sm) computes to 14px, not 28px: rem is
  // converted to px at build, so the page's root font size cannot scale it.
  const action = page.getByRole("button", { name: FREE_ACTION });
  await expect(action).toBeVisible();
  expect(await action.evaluate((el) => getComputedStyle(el).fontSize)).toBe("14px");
  // The kit's font stack, not the browser's Times: WXT's reset clears the host's font.
  expect(await action.evaluate((el) => getComputedStyle(el).fontFamily)).toContain("system-ui");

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

  // The close control hides the card for this page view, for the user and
  // not for a script of the page. (A first-run prompt may already be up; it
  // closes first.)
  await dismissWall(page);
  await host.evaluate((el, label) => {
    el.shadowRoot?.querySelector<HTMLElement>(`[aria-label="${label}"]`)?.click();
  }, hideLabel);
  await expect(action).toBeVisible();
  await page.getByRole("button", { name: hideLabel }).click();
  await expect(action).toBeHidden();
});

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
  await expect(modals(popup, SIGN_IN_WALL)).toBeVisible();
  await page.waitForTimeout(500);
  await expect(modals(page)).toHaveCount(0);
  await popup.close();
  await page.waitForTimeout(500);
  await expect(modals(page)).toHaveCount(0);

  // A wall raised on the page renders on the page: the use that spends the
  // allowance runs and the sign-in wall follows it. The nine uses before it
  // raise nothing.
  const action = page.getByRole("button", { name: FREE_ACTION });
  for (let i = 0; i < 9; i += 1) await action.click();
  await expect(action).toContainText("1/10");
  await expect(modals(page)).toHaveCount(0);
  await action.click();
  await expect(modals(page, SIGN_IN_WALL)).toBeVisible();

  // module:sidepanel:start
  // ...and hides while a side panel is open, which shows that same wall.
  const sidepanel = await context.newPage();
  await sidepanel.goto(`chrome-extension://${extensionId}/sidepanel.html`);
  await expect(modals(sidepanel, SIGN_IN_WALL)).toBeVisible();
  await expect(modals(page)).toHaveCount(0);
  await sidepanel.close();
  await expect(modals(page, SIGN_IN_WALL)).toBeVisible();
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
  await expect(modals(reopened)).toHaveCount(0);
});

test("the content script stays off the extension's own sign-in and billing pages", async ({ context }) => {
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

test("a page with the status card leaves a stopped background stopped", async ({ context, extensionId }) => {
  const page = await openStub(context);
  await expect(page.locator("extensionstart-ui")).toBeAttached();
  await expectBrowsingLeavesWorkerStopped(context, page, extensionId);
});
