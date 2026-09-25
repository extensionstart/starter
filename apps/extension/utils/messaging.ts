import { defineMessaging } from "@extensionstart/core-ext";
import type { AuthUser } from "@extensionstart/core-auth";
import type { Verdict } from "@extensionstart/paywall"; // module:paywall
import type { FeatureId } from "@/paywall.config"; // module:paywall

// module:backend-firebase:start
/**
 * The hosted sign-in page's answer, relayed by the offscreen document
 * (backend/firebase-hosting/public/signInWithPopup.js): Google's tokens, or
 * a Firebase auth error code.
 */
export type OffscreenAuthResult = { idToken: string | null; accessToken: string | null } | { error: string };
// module:backend-firebase:end

/**
 * Every runtime message in the extension, typed end-to-end.
 * Key = message type, param = payload, return = response.
 */
export interface ExtensionProtocol {
  /** UI → background: interactive Google sign-in (web-auth-flow, offscreen fallback). */
  signIn(data: void): AuthUser;
  /** UI → background: revoke the account's sessions, sign out, and clear the stored user. */
  signOut(data: void): void;
  /** UI → background: email/password flows. */
  emailSignIn(data: { email: string; password: string }): AuthUser;
  emailSignUp(data: { email: string; password: string }): AuthUser;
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
  // module:billing:end
  // module:paywall:start
  /**
   * UI/content → background: the one paywall call. Checks the feature
   * against paywall.config.ts, counts the use on the free plan, consumes
   * credits for credit features (server-side, before the work), and
   * publishes the wall when access is denied, or with the use that spends
   * an allowance or the last credits (that use is allowed: the work runs
   * and the wall follows it). `allowed: false` = stop; the wall is already
   * rendering.
   */
  access(data: { feature: FeatureId }): Verdict;
  /** Raise the upgrade prompt explicitly (manual placement). */
  paywallOpen(data: void): void;
  /** "Maybe later" on the active wall (starts the prompt cooldown). */
  paywallDismiss(data: void): void;
  /** Settings dev tools: wipe local counters, dismissals, and the active wall. */
  paywallReset(data: void): void;
  /** content → background: the tab this script runs in, to render only the walls raised there. */
  tabId(data: void): { tabId: number | null };
  // module:paywall:end
  // module:backend-firebase:start
  /** background → offscreen document: get auth from the hosted iframe. */
  offscreenGetAuth(data: void): OffscreenAuthResult;
  // module:backend-firebase:end
}

export const { sendMessage, onMessage } = defineMessaging<ExtensionProtocol>();
