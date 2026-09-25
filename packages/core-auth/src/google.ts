/**
 * Google sign-in via chrome.identity.launchWebAuthFlow — the MV3-native path
 * (signInWithRedirect never works in MV3; signInWithPopup only via the
 * offscreen fallback). Implicit flow: a `token id_token` response with a
 * nonce, no client secret anywhere, on every Chromium browser and Firefox.
 * Use a "Web application" OAuth client with the redirect
 * `https://<ext-id>.chromiumapp.org/`.
 *
 * chrome.identity.getAuthToken is deliberately not used: it needs a
 * "Chrome Extension" client and the manifest `oauth2` key, never shows the
 * account chooser, and is Chrome-only.
 */
import { GoogleAuthProvider, type AuthCredential } from "firebase/auth/web-extension";
import { AuthError } from "./types";
import { launchWebAuthFlow } from "./web-auth";
import type { InteractiveCredentialProvider } from "./strategy";

export interface GoogleWebAuthFlowOptions {
  /** OAuth client ID (Web application type with the chromiumapp.org redirect). */
  clientId: string;
}

const AUTH_ENDPOINT = "https://accounts.google.com/o/oauth2/v2/auth";

function base64UrlEncode(bytes: Uint8Array): string {
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function randomToken(byteLength = 32): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return base64UrlEncode(bytes);
}

export function googleWebAuthFlow(options: GoogleWebAuthFlowOptions): InteractiveCredentialProvider {
  async function viaImplicitFlow(): Promise<AuthCredential> {
    const state = randomToken(16);
    const nonce = randomToken(16);
    const params = new URLSearchParams({
      client_id: options.clientId,
      response_type: "token id_token",
      redirect_uri: chrome.identity.getRedirectURL(),
      scope: "openid email profile",
      state,
      nonce,
      prompt: "select_account",
    });
    const redirectUrl = await launchWebAuthFlow(`${AUTH_ENDPOINT}?${params.toString()}`);
    const fragment = new URLSearchParams(new URL(redirectUrl).hash.slice(1));
    if (fragment.get("state") !== state) {
      throw new AuthError("invalid-credential", "OAuth state mismatch");
    }
    if (fragment.get("error") === "access_denied") {
      throw new AuthError("cancelled");
    }
    const idToken = fragment.get("id_token");
    const accessToken = fragment.get("access_token");
    if (!idToken && !accessToken) {
      throw new AuthError("unknown", `OAuth error: ${fragment.get("error") ?? "no tokens in redirect"}`);
    }
    return GoogleAuthProvider.credential(idToken, accessToken);
  }

  return { getCredential: viaImplicitFlow };
}
