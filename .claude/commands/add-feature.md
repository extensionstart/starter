---
description: Build a feature on the kit's feature pattern (YourFeature.tsx), the first one in its place
argument-hint: feature name, e.g. "summarize-page"
---

Add a new feature to the extension: **$ARGUMENTS**

Follow the kit's feature pattern (reference: `apps/extension/components/YourFeature.tsx`
and https://extensionstart.com/docs/getting-started/first-feature/):

1. **Component.** The first feature takes the demo's place: rename
   `apps/extension/components/YourFeature.tsx` to `<FeatureName>.tsx` and replace its
   buttons. The name changes in three places: the file, its import in
   `components/HubPage.tsx`, and every `module.json` that lists it
   (`grep -rl YourFeature --include=module.json .`; `pnpm test` names any manifest still
   pointing at the old path). Every later feature is a new
   `apps/extension/components/<FeatureName>.tsx` modeled on the first. Follow Material 3
   (AGENTS.md Conventions, and https://extensionstart.com/docs/guides/theming/):
   primitives from `@extensionstart/ui` (Button, Card, ListItem, TextField, …), never
   hand-rolled controls, and the color roles (`bg-background`, `text-muted-foreground`,
   `text-primary`, …), which switch with the theme, so no `dark:` pairs. Raw Tailwind
   palettes are lint-banned.
2. **Mount it.** `components/HubPage.tsx` mounts it inside `<AccountHub>` (the Home tab),
   the page every hub surface mounts: update the import there for the first feature, and
   add a later one beside it.
3. **Background work?** Anything that needs the backend or the user's tokens: add a typed
   message to `ExtensionProtocol` in `apps/extension/utils/messaging.ts` and a top-level
   `onMessage` handler in the matching `apps/extension/entrypoints/background/` module. All
   listeners register synchronously at top level; await hydration inside handlers. ID tokens
   stay background-only. Other browser APIs (`chrome.tabs`, `chrome.scripting`) the popup
   calls directly. If it needs a new `chrome.*` API, run /add-permission first.
4. **Reading the page in the current tab?** Use `activeTab` + `scripting` (run
   /add-permission for both): opening the popup grants the extension that one tab, with no
   install-time warning and no access to other tabs. From the component:
   ```ts
   const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
   if (tab?.id === undefined) return;
   const [injection] = await browser.scripting.executeScript({ target: { tabId: tab.id }, func: readPage });
   const data = injection?.result;
   ```
   - `readPage` runs inside the page and is sent there as source text: no imports, no
     variables from outside the function, plain syntax (object spread and similar get a
     bundler helper that stays behind), and it returns plain JSON data.
   - The call rejects on pages the browser keeps for itself (`chrome://`, the new tab page,
     the Chrome Web Store, the PDF viewer, other extensions' pages): catch it, say the page
     can't be read, and call `access` only after the read succeeded.
   - Selected text: `window.getSelection()` misses a selection inside a text field, so read
     `selectionStart`/`selectionEnd` of a focused `<textarea>` or text `<input>` first. Never
     read a password field (`type="password"`): Chrome reports its bullets as the selection.
   - Keep the parsing that turns the result into your feature's output in a pure function
     that a unit test can call (unit tests have no DOM).
   - E2e: Playwright can't click the toolbar, so it never grants `activeTab`. Stub
     `executeScript` in the popup so it runs the function the popup passes, as built (the
     source text Chrome would send), in a real page:
     ```ts
     await popup.exposeFunction("runInPage", (source: string) => article.evaluate(`(${source})()`));
     await popup.addInitScript(() => {
       const runInPage = (source: string) =>
         (window as unknown as { runInPage: (source: string) => Promise<unknown> }).runInPage(source);
       chrome.scripting.executeScript = (async ({ func }: { func: () => unknown }) => [
         { frameId: 0, documentId: "page", result: await runInPage(String(func)) },
       ]) as unknown as typeof chrome.scripting.executeScript;
     });
     ```
     Running the spec's own import of `readPage` instead would test a copy, not the code
     the popup ships.
   - E2e for a refused page: open a real one from the background
     (`worker.evaluate((url) => chrome.tabs.create({ url }), "chrome://version/")`), make the
     popup's current tab that tab (stub `chrome.tabs.query` to return its id), and leave
     `executeScript` unstubbed, so Chrome itself refuses. Assert the message and that no
     free use was spent.
   - Say what you read in `apps/site/src/pages/privacy.astro` (/add-permission, step 6).
   - Clipboard: an extension page writes with `navigator.clipboard.writeText` after a click,
     no permission needed. In e2e, Playwright can't grant clipboard access to a
     `chrome-extension://` page, so record the writes instead of reading the clipboard
     back: wrap `navigator.clipboard.writeText` in an `addInitScript` that keeps each text.
5. **Its own module.** A feature that adds a permission or an env variable gets
   `apps/extension/modules/<id>/module.json` (shape: `tooling/config/module.schema.json`):
   its files, including its tests, and the permission with the reason in `description`,
   which the store listing reuses. Markers are optional for your own module.
6. **New stored state?** Any new or changed `chrome.storage` shape needs a migration: run
   /add-migration.
<!-- module:billing:start -->
7. **Paywall wiring**, through the typed protocol only (`sendMessage` from `@/utils/messaging`,
   never raw `runtime.sendMessage`). Two files:
   - `apps/extension/paywall.config.ts`: list the feature with its value:
     `"free"` (core; each use counts toward the upgrade prompt) · `"pro"` (locked on the
     free plan) · `{ free: N, per: "day" | "week" | "month" | "ever" }` (free allowance,
     unlimited on Pro) · `{ credits: N }` (server-metered).
   - The call site: `const { allowed } = await sendMessage("access", { feature: "<id>" });`
     then `if (!allowed) return;`. Call it right before the step that delivers the value,
     after anything that can fail through no fault of the user (reading the page, a network
     call), so a failure never spends a free use. The wall is already up by then:
     `<PaywallOverlay>` is mounted in every surface and reads `storage.local.paywall`. A `"free"` feature can
     fire and forget the same call. Put `<LockBadge feature="<id>" />` and
     `<UsageMeter feature="<id>" />` inside the control (give it `relative overflow-hidden`);
     each renders only when it applies. Don't build any paywall UI yourself.
   - A snackbar after the work (`useToast().add({ title })`) is fine: it sits under any
     wall that follows. E2e specs find walls with `modals(page)` from `e2e/fixtures.ts`
     (Modal's `aria-modal="true"`), never `getByRole("dialog")` alone, which also matches
     snackbars.
8. **Policy guard.** Gate Pro extras only. The core listed functionality must work before
   any wall (at least one `"free"` or limited feature; review accounts are fresh installs).
<!-- module:billing:end -->

Constraints:
- No `innerHTML`/`dangerouslySetInnerHTML`; page-derived strings render as text.
- No `setTimeout` across service-worker wakeups: use `defineAlarm` (it needs the `alarms`
  permission, which the kit does not request: run /add-permission first).
- Product-wide words (names, links, emails, plan names) come from
  `apps/extension/site.config.ts`; the feature's own labels live in its component.

<!-- module:billing:start -->
Replacing the kit's demo:
- The e2e specs click the demo's buttons through `FREE_ACTION` and `PREMIUM_BUTTON` in
  `apps/extension/e2e/fixtures.ts`, and `paywallRecipe` there reads the recipe from the
  kinds of rules in `paywall.config.ts`, whatever the feature ids. Point the two constants
  at your own core and paid controls, and rewrite or delete the specs that only show the
  demo, in the same commit.
- The demo feature ids (`your-free-action`, `premium-demo`) are also called by the on-page
  status card, while the clone has it (`apps/extension/entrypoints/content/`). A product
  without on-page UI removes it with the wizard: commit, then
  `pnpm create extstart --on-page no --yes` deletes the content script, the card and their
  e2e tests (module `on-page`), and the manifest asks for no access to websites. Then
  replace the demo ids in `paywall.config.ts` with yours.
<!-- module:billing:end -->

Definition of done: all must pass from the repo root.
```sh
pnpm format && pnpm typecheck && pnpm lint && pnpm test
pnpm e2e
```
