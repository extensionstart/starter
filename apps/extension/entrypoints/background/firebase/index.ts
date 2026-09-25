/**
 * The Firebase stack (see ../backend.ts): the auth strategy and email flows
 * the shared modules use, plus the Firebase-only mirrors, imported in
 * dependency order so every listener registers synchronously at the top
 * level.
 */
import {
  createAuthStrategy,
  googleWebAuthFlow,
  sendPasswordReset,
  signInWithEmail,
  signUpWithEmail,
} from "@extensionstart/core-auth";
import { auth, firebaseConfigured } from "@/utils/firebase";
import type { Backend } from "../backend";
import { offscreenPopup } from "./offscreen-signin";
import { watchEntitlements } from "./entitlements"; // module:billing
import "./broadcasts"; // module:broadcasts

const GOOGLE_OAUTH_CLIENT_ID = import.meta.env.WXT_GOOGLE_OAUTH_CLIENT_ID;

export const backend = {
  configured: firebaseConfigured,
  setupHint:
    "Firebase isn't configured yet: paste your web app config into apps/extension/utils/firebase.ts (see https://extensionstart.com/docs/guides/auth/).",
  // Google sign-in: chrome.identity's web-auth-flow once an OAuth client ID
  // is configured, the offscreen signInWithPopup fallback until then. Both
  // hand the strategy a Google credential, so anonymous linking and error
  // mapping are the same on either path.
  strategy: createAuthStrategy(auth, {
    interactive: GOOGLE_OAUTH_CLIENT_ID ? googleWebAuthFlow({ clientId: GOOGLE_OAUTH_CLIENT_ID }) : offscreenPopup(),
  }),
  watchEntitlements, // module:billing
  signInWithEmail: (email, password) => signInWithEmail(auth, email, password),
  signUpWithEmail: (email, password) => signUpWithEmail(auth, email, password),
  sendPasswordReset: (email) => sendPasswordReset(auth, email),
} satisfies Backend;
