# ExtensionStart

Monorepo for the ExtensionStart browser-extension starter kit (WXT + React 19 + Tailwind 4, MV3-correct auth & billing on your choice of Firebase or Supabase).

## Layout

| Path | What |
| --- | --- |
| `apps/extension` | The extension app (WXT). Manifest is generated from `wxt.config.ts`. |
| `apps/site` | Your website template (Astro, static): landing page + help center + Chrome-Web-Store-ready privacy/terms + changelog + the welcome page every install opens, rebranded via `src/site.ts`. |
| `packages/` | Framework-free cores + React subpaths (`core-ext`, `core-auth`, `core-billing`, `paywall`, `ui`); each prunable module carries a `module.json` manifest (see the [modules guide](https://extensionstart.com/docs/guides/modules/)). |
| `backend/` | The same Hono API for both stacks: Cloud Functions v2 (`functions/`), Supabase Edge (`supabase/`), plus the Firebase Hosting auth-fallback site (`firebase-hosting/`). |
| `tooling/` | Shared lint/TypeScript/Prettier config (`tooling/config`) and the `create-extstart` setup wizard (`tooling/create`). |

## Commands

```sh
pnpm install
pnpm create extstart   # the setup wizard: name, modules, backend, payments
pnpm dev
```

Before you commit: `pnpm format`, `pnpm typecheck`, `pnpm lint`, `pnpm test`, and `pnpm e2e` (the extension against a real Chromium). The wizard writes `apps/extension/.env`; the variables are in the [env reference](https://extensionstart.com/docs/reference/env/).

Agent instructions live in `AGENTS.md` (`CLAUDE.md` and `.cursor/rules/` are symlinks to it). Tested agent recipes for common tasks live in `.claude/commands/`: slash commands in Claude Code, copy-paste prompts anywhere else. `.mcp.json` preconfigures the [chrome-devtools-mcp](https://github.com/ChromeDevTools/chrome-devtools-mcp) server, which lets an agent drive a live Chrome to debug the extension. Claude Code picks it up on first run; see the [AI agents guide](https://extensionstart.com/docs/guides/ai-agents/).
