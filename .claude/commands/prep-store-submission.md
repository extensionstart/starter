---
description: Pre-flight a Chrome/Firefox/Edge store submission — builds, audits, assets, disclosures
---

Prepare this extension for store submission. Runbook: `docs/publishing.md` (in-repo) and
https://extensionstart.com/docs/publishing/first-submission/. Work through every step and
report a pass/fail checklist at the end.

1. **Green tree first.** From the repo root:
   `pnpm format && pnpm typecheck && pnpm lint && pnpm test` and `pnpm e2e`.
   Fix failures before packaging.
2. **Remote-code audit** (CWS bans remotely hosted code in MV3):
   `pnpm audit:remote-code` — scans the built output. Must pass clean. Remote *data*
   (broadcasts) is fine; remote *code* or obfuscation is not.
3. **Build the zips** (per browser, from the root):
   `pnpm zip` (Chrome) · `pnpm zip:firefox` · `pnpm zip:edge`.
   Output lands in `apps/extension/.output/`. Version comes from `wxt.config.ts`
   (`manifest.version`) — bump it; stores reject a re-used version. The zips never
   carry the manifest `key` (a new store item rejects it); unpacked builds keep it.
4. **Store assets:** `pnpm store-assets` regenerates promo/screenshot assets from
   `apps/extension/store-assets/` (see its README). Check screenshots show the CURRENT
   UI — stale screenshots are a review flag.
5. **Manifest sanity:** inspect the generated manifest in the zip. Every permission must
   have a shipped feature using it (justifications come from the `module.json` files —
   pruned modules must not leave permissions behind). Content-script `matches` as
   narrow as the product allows; the demo `https://*/*` match must be gone or justified.
6. **Privacy disclosures:** walk the questionnaire answers at
   https://extensionstart.com/docs/publishing/privacy-disclosures/ — they describe the
   UNMODIFIED kit (auth profile → Firebase; billing → Stripe/Firestore; usage counters
   → `usage/{uid}`). If the product added ANY collection
   (analytics, page content, new APIs), the answers change — underselling collection is
   a rejection/takedown class. Confirm privacy policy + terms pages in `apps/site` are
   deployed and linked, and that `apps/extension/site.config.ts` `urls.docs`,
   `urls.privacy`, and `supportEmail` are the product's own (no `extensionstart.com`:
   those are the kit's demo values; the sign-in form links `urls.privacy`).
7. **Listing copy:** single-purpose description matching what the extension does. If
   `apps/extension/paywall.config.ts` sets `paidOnly: true`, the listing MUST carry the
   sentence in `site.config.ts` `store.paidDisclosure` (print it; CWS "Accepting Payment"
   policy) and the reviewer notes must include a test account plus how to reach the paid
   features (login-wall rejections are Yellow Magnesium: reviewer could not reproduce).
   Otherwise core listed functionality works for a fresh, signed-out review account (the
   config guarantees a free path; the prompt is dismissible). For Edge, add the price
   range and trial terms to the listing.
8. **Dry-run the upload:** `pnpm submit:dry` (wraps `apps/extension/scripts/submit.mjs`).
   Real publishing runs from CI with scoped store credentials — never from a laptop.
9. **Extension ID for Google sign-in:** the store item has its own ID. Remind the user to
   either add `https://<store-id>.chromiumapp.org/` to the OAuth client, or paste the
   store's public key (dashboard → Package → View public key) into
   `apps/extension/extension-public-key.txt` and commit it, so development and the store
   share one ID. Edge Add-ons assigns yet another ID. Guide:
   https://extensionstart.com/docs/publishing/first-submission/#keep-one-extension-id

Definition of done: steps 1–2 green, three zips build, `pnpm submit:dry` succeeds, and
the checklist from steps 5–7 has no open items.
