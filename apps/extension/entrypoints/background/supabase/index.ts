// module:backend-supabase
/**
 * The Supabase stack (see ../backend.ts): the auth strategy and email flows
 * the shared modules use, plus the Supabase-only mirrors, imported in
 * dependency order so every listener registers synchronously at the top
 * level.
 *
 * Google sign-in runs Supabase's authorize endpoint through
 * chrome.identity.launchWebAuthFlow (PKCE): no OAuth client id in the
 * extension env. Configure the Google provider once in the Supabase
 * dashboard and add chrome.identity.getRedirectURL() to the redirect
 * allowlist. There is no offscreen fallback on this stack, and the flow
 * works on Firefox too.
 */
import {
  confirmPasswordReset,
  createSupabaseAuthStrategy,
  sendPasswordReset,
  signInWithEmail,
  signUpWithEmail,
} from "@extensionstart/core-auth/supabase";
import { onMessage } from "@/utils/messaging";
import { supabase, supabaseConfigured } from "@/utils/supabase";
import type { Backend } from "../backend";
import { watchEntitlements } from "./entitlements"; // module:billing
import "./broadcasts"; // module:broadcasts

export const backend = {
  configured: supabaseConfigured,
  setupHint:
    "Supabase isn't configured yet: set WXT_SUPABASE_URL and WXT_SUPABASE_ANON_KEY in apps/extension/.env (see https://extensionstart.com/docs/guides/auth/).",
  strategy: createSupabaseAuthStrategy(supabase),
  watchEntitlements, // module:billing
  signInWithEmail: (email, password) => signInWithEmail(supabase, email, password),
  signUpWithEmail: (email, password) => signUpWithEmail(supabase, email, password),
  sendPasswordReset: (email) => sendPasswordReset(supabase, email),
} satisfies Backend;

// Supabase hosts no reset page, so its reset email carries a code. This
// step takes it with the new password and signs the user in.
onMessage("emailConfirmPasswordReset", ({ email, code, password }) => {
  if (!supabaseConfigured) throw new Error(backend.setupHint);
  return confirmPasswordReset(supabase, email, code, password);
});
