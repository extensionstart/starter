/**
 * Google sign-in through chrome.identity.launchWebAuthFlow, the path that
 * works in MV3 (signInWithRedirect never does, and signInWithPopup only via
 * the offscreen fallback). It uses the implicit flow, so no client secret
 * ships anywhere: Google puts the tokens (`token id_token`) in the redirect,
 * and the returned state and nonce must match the ones sent. It works on every Chromium browser and Firefox. Use a "Web application" OAuth
 * client whose redirect URI is `https://<extension-id>.chromiumapp.org/`.
 *
 * chrome.identity.getAuthToken is not used on purpose: it needs a "Chrome
 * Extension" client and the manifest `oauth2` key, never shows the account
 * chooser, and is Chrome-only.
 */
import { GoogleAuthProvider, type AuthCredential } from "firebase/auth/web-extension";
import { AuthError } from "./types";
import { launchWebAuthFlow } from "./web-auth";
import type { InteractiveCredentialProvider } from "./strategy";

export interface GoogleWebAuthFlowOptions {
  /** The OAuth client ID ("Web application" type, with the chromiumapp.org redirect). */
  clientId: string;
}

const AUTH_ENDPOINT = "https://accounts.google.com/o/oauth2/v2/auth";

/** 16 random bytes, base64url-encoded: a value for `state` or `nonce`. */
function randomToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** The nonce inside an ID token. Firebase checks the token's signature when the credential is used. */
function nonceOf(idToken: string): unknown {
  const payload = (idToken.split(".")[1] ?? "").replace(/-/g, "+").replace(/_/g, "/");
  return (JSON.parse(atob(payload)) as { nonce?: unknown }).nonce;
}

export function googleWebAuthFlow(options: GoogleWebAuthFlowOptions): InteractiveCredentialProvider {
  return {
    async getCredential(): Promise<AuthCredential> {
      const state = randomToken();
      const nonce = randomToken();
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
      if (!idToken) {
        throw new AuthError("unknown", `OAuth error: ${fragment.get("error") ?? "no tokens in redirect"}`);
      }
      if (nonceOf(idToken) !== nonce) {
        throw new AuthError("invalid-credential", "OAuth nonce mismatch");
      }
      return GoogleAuthProvider.credential(idToken, accessToken);
    },
  };
}
