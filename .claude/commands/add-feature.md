---
description: Scaffold a new feature off YourFeature.tsx, the kit's feature pattern
argument-hint: feature name, e.g. "summarize-page"
---

Add a new feature to the extension: **$ARGUMENTS**

Follow the kit's feature pattern (reference: `apps/extension/components/YourFeature.tsx`
and https://extensionstart.com/docs/getting-started/first-feature/):

1. **Component.** Create `apps/extension/components/<FeatureName>.tsx` modeled on
   `YourFeature.tsx`. Follow Material 3 (AGENTS.md Conventions, and
   https://extensionstart.com/docs/guides/theming/): primitives from `@extensionstart/ui`
   (Button, Card, ListItem, TextField, …), never hand-rolled controls, and the color roles
   (`bg-background`, `text-muted-foreground`, `text-primary`, …), which switch with the
   theme, so no `dark:` pairs. Raw Tailwind palettes are lint-banned.
2. **Mount it.** Import it in `apps/extension/components/HubPage.tsx`, the page every hub
   surface mounts, inside `<AccountHub>` (the Home tab).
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
     variables from outside the function, and it returns plain JSON data.
   - The call rejects on pages the browser keeps for itself (`chrome://`, the Chrome Web
     Store, the PDF viewer, other extensions' pages): catch it and say the page can't be read.
   - Keep the parsing that turns the result into your feature's output in a pure function
     that a unit test can call (unit tests have no DOM).
   - E2e: Playwright can't click the toolbar, so it never grants `activeTab`. Stub
     `executeScript` in the popup and run the real function in a real page:
     ```ts
     await popup.exposeFunction("readTab", () => article.evaluate(readPage));
     await popup.addInitScript(() => {
       const readTab = () => (window as unknown as { readTab: () => Promise<unknown> }).readTab();
       chrome.scripting.executeScript = (async () => [
         { frameId: 0, documentId: "page", result: await readTab() },
       ]) as unknown as typeof chrome.scripting.executeScript;
     });
     ```
   - Say what you read in `apps/site/src/pages/privacy.astro` (/add-permission, step 6).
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
Removing the kit's demo later (`YourFeature.tsx` and the on-page status card): most e2e
tests click its buttons. Point those tests at your own feature, or delete the ones that only
show the demo, in the same commit.
<!-- module:billing:end -->

Definition of done: all must pass from the repo root.
```sh
pnpm format && pnpm typecheck && pnpm lint && pnpm test
pnpm e2e
```
