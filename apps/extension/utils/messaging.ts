import { defineMessaging } from "@extensionstart/core-ext";
import type { AuthUser } from "@extensionstart/core-auth";
import type { Verdict } from "@extensionstart/paywall"; // module:billing
import type { FeatureId } from "@/paywall.config"; // module:billing

// module:backend-firebase:start
/**
 * The hosted sign-in page's answer, relayed by the offscreen document
 * (backend/firebase-hosting/public/signInWithPopup.js): Google's tokens, or
 * a Firebase auth error code.
 */
export type OffscreenAuthResult = { idToken: string | null; accessToken: string | null } | { error: string };
// module:backend-firebase:end

/**
 * Every runtime message in the extension, typed end to end: the key is the
 * message type, the parameter its payload, the return type its response.
 *
 * This is the boundary between contexts. Extension pages and the content
 * script read state from storage and ask the background, through these
 * messages, for anything that needs the backend or the user's tokens: only
 * the background holds those. Extension pages call other browser APIs
 * (chrome.tabs, chrome.scripting) directly.
 */
export interface ExtensionProtocol {
  /** UI → background: interactive Google sign-in (web auth flow, or the offscreen fallback). */
  signIn(data: void): AuthUser;
  /** UI → background: revoke the account's sessions, sign out, and clear the stored user. */
  signOut(data: void): void;
  /** UI → background: email/password flows. A sign-up answers null while its address waits to be confirmed. */
  emailSignIn(data: { email: string; password: string }): AuthUser;
  emailSignUp(data: { email: string; password: string }): AuthUser | null;
  emailPasswordReset(data: { email: string }): void;
  // module:backend-supabase:start
  /** Supabase: the reset email's code and the new password; signs the user in. */
  emailConfirmPasswordReset(data: { email: string; code: string; password: string }): AuthUser;
  // module:backend-supabase:end
  // module:billing:start
  /** UI → background: checkout and the customer portal (background/billing.ts). */
  billingCheckout(data: { lookupKey: string }): void;
  billingPortal(data: void): void;
  /** UI → background: refresh the cached prices when they are stale (background/prices.ts). */
  billingPrices(data: void): void;
  /**
   * UI/content → background: the one paywall call, made before the work.
   * Checks the feature against paywall.config.ts, counts a free use, and
   * spends credits on the server for a credit feature. `allowed: false`
   * means stop: the wall is already up. The use that spends the last of an
   * allowance or of the credits is allowed, and its wall follows it.
   */
  access(data: { feature: FeatureId }): Verdict;
  /** Raise the upgrade prompt yourself (manual placement). */
  paywallOpen(data: void): void;
  /** "Maybe later" on the active wall (starts the prompt cooldown). */
  paywallDismiss(data: void): void;
  /** The Settings tab's dev tools: wipe the local counters, dismissals, and the active wall. */
  paywallReset(data: void): void;
  /** content → background: the tab this script runs in, to render only the walls raised there. */
  tabId(data: void): { tabId: number | null };
  // module:billing:end
  // module:backend-firebase:start
  /** background → offscreen document: get auth from the hosted iframe. */
  offscreenGetAuth(data: void): OffscreenAuthResult;
  // module:backend-firebase:end
}

export const { sendMessage, onMessage } = defineMessaging<ExtensionProtocol>();
