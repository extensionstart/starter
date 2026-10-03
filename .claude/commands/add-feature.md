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
3. **Background work?** Add a typed message to `ExtensionProtocol` in
   `apps/extension/utils/messaging.ts` and a top-level `onMessage` handler in the matching
   `apps/extension/entrypoints/background/` module. All listeners register synchronously at
   top level; await hydration inside handlers. ID tokens stay background-only. If it needs a
   new `chrome.*` API, run /add-permission first.
4. **New stored state?** Any new or changed `chrome.storage` shape needs a migration: run
   /add-migration.
<!-- module:billing:start -->
5. **Paywall wiring**, through the typed protocol only (`sendMessage` from `@/utils/messaging`,
   never raw `runtime.sendMessage`). Two files:
   - `apps/extension/paywall.config.ts`: list the feature with its value:
     `"free"` (core; each use counts toward the upgrade prompt) · `"pro"` (locked on the
     free plan) · `{ free: N, per: "day" | "week" | "month" | "ever" }` (free allowance,
     unlimited on Pro) · `{ credits: N }` (server-metered).
   - The call site: `const { allowed } = await sendMessage("access", { feature: "<id>" });`
     then `if (!allowed) return;`. The wall is already up by then: `<PaywallOverlay>` is
     mounted in every surface and reads `storage.local.paywall`. A `"free"` feature can
     fire and forget the same call. Put `<LockBadge feature="<id>" />` and
     `<UsageMeter feature="<id>" />` inside the control (give it `relative overflow-hidden`);
     each renders only when it applies. Don't build any paywall UI yourself.
6. **Policy guard.** Gate Pro extras only. The core listed functionality must work before
   any wall (at least one `"free"` or limited feature; review accounts are fresh installs).
<!-- module:billing:end -->

Constraints:
- No `innerHTML`/`dangerouslySetInnerHTML`; page-derived strings render as text.
- No `setTimeout` across service-worker wakeups: use `defineAlarm` (it needs the `alarms`
  permission, which the kit does not request: run /add-permission first).
- Copy and branding come from `apps/extension/site.config.ts`, not hardcoded strings.

Definition of done: all must pass from the repo root.
```sh
pnpm format && pnpm typecheck && pnpm lint && pnpm test
pnpm e2e
```
