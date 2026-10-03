/**
 * Chromium-only Google sign-in fallback, used while no
 * WXT_GOOGLE_OAUTH_CLIENT_ID is configured: signInWithPopup runs in a page
 * on your Firebase Hosting (backend/firebase-hosting), framed by an
 * offscreen document (entrypoints/offscreen), and hands back Google's
 * tokens. The auth strategy signs in with them like any other credential,
 * so anonymous linking and error mapping match the web-auth-flow path.
 */
import { FirebaseError } from "firebase/app";
import { GoogleAuthProvider, type AuthCredential } from "firebase/auth/web-extension";
import { AuthError, type InteractiveCredentialProvider } from "@extensionstart/core-auth";
import { sendMessage } from "@/utils/messaging";
import { FIREBASE_HOSTING_URL as HOSTING_URL } from "@/utils/urls";

let creatingOffscreen: Promise<void> | null = null;
let pendingCredential: Promise<AuthCredential> | null = null;

async function hasOffscreenDocument(): Promise<boolean> {
  const contexts = await browser.runtime.getContexts({
    contextTypes: ["OFFSCREEN_DOCUMENT"],
  });
  return contexts.some((c) => c.documentUrl === browser.runtime.getURL("/offscreen.html"));
}

async function setupOffscreen(): Promise<void> {
  if (await hasOffscreenDocument()) return;
  // Concurrent sign-ins share one creation; a failed one is not cached.
  creatingOffscreen ??= browser.offscreen
    .createDocument({
      url: "/offscreen.html",
      reasons: [browser.offscreen.Reason.DOM_SCRAPING],
      justification: "Firebase Authentication",
    })
    .finally(() => {
      creatingOffscreen = null;
    });
  await creatingOffscreen;
}

async function closeOffscreenDocument(): Promise<void> {
  if (await hasOffscreenDocument()) await browser.offscreen.closeDocument();
}

/**
 * The popup opens from the offscreen document, which has no window of its
 * own, so Chrome can open it behind the current window: bring it to the
 * front. windows.update needs no permission.
 */
function focusPopup({ id }: { id?: number | undefined }): void {
  if (id !== undefined) void browser.windows.update(id, { focused: true }).catch(() => {});
}

async function getCredential(): Promise<AuthCredential> {
  if (!browser.offscreen) {
    throw new AuthError(
      "unknown",
      "Google sign-in on this browser needs WXT_GOOGLE_OAUTH_CLIENT_ID (the offscreen fallback is Chromium-only).",
    );
  }
  if (!HOSTING_URL) {
    throw new AuthError(
      "unknown",
      "Google sign-in needs WXT_GOOGLE_OAUTH_CLIENT_ID, or WXT_FIREBASE_HOSTING_URL for the offscreen fallback (see https://extensionstart.com/docs/guides/auth/).",
    );
  }
  // Registered for this sign-in only, not at the top level: the worker is
  // awake while it waits, and no other new window should start it.
  browser.windows.onCreated.addListener(focusPopup, { windowTypes: ["popup"] });
  try {
    await setupOffscreen();
    const result = await sendMessage("offscreenGetAuth");
    // A Firebase auth code (auth/popup-closed-by-user, …): the strategy maps it.
    if ("error" in result) throw new FirebaseError(result.error, `Google sign-in failed (${result.error}).`);
    if (!("idToken" in result)) {
      throw new AuthError(
        "unknown",
        "The sign-in page on your Firebase Hosting is out of date: redeploy backend/firebase-hosting.",
      );
    }
    return GoogleAuthProvider.credential(result.idToken, result.accessToken);
  } finally {
    browser.windows.onCreated.removeListener(focusPopup);
    void closeOffscreenDocument();
  }
}

/** The fallback as the auth strategy's credential provider. */
export function offscreenPopup(): InteractiveCredentialProvider {
  // A second click while the popup is open waits for the same answer
  // instead of starting a second relay.
  return {
    getCredential: () =>
      (pendingCredential ??= getCredential().finally(() => {
        pendingCredential = null;
      })),
  };
}
