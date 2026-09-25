/**
 * AuthStrategy — the one auth surface app code talks to. How the
 * interactive credential is obtained (web-auth-flow, offscreen popup, …) is
 * pluggable; everything else (Firebase session, tokens, state) is shared.
 *
 * Every read gates on `auth.authStateReady()` — after a service-worker
 * wake, Firebase needs a tick to rehydrate persistence, and a gated check that
 * runs before rehydration sees a phantom signed-out state. Requires firebase
 * ≥ 10.4 (authStateReady + web-extension persistence fixes); the kit pins ^12.
 */
import {
  linkWithCredential,
  onIdTokenChanged,
  signInAnonymously as firebaseSignInAnonymously,
  signInWithCredential,
  signOut as firebaseSignOut,
  type Auth,
  type AuthCredential,
} from "firebase/auth/web-extension";
import { AuthError, errorCode, type AuthErrorCode, type AuthStrategy, type AuthUser } from "./types";
import type { User as FirebaseUser } from "firebase/auth/web-extension";

/** Clean user shape from a Firebase user — never the raw internals. */
export function toAuthUser(user: FirebaseUser): AuthUser {
  return {
    uid: user.uid,
    email: user.email,
    displayName: user.displayName,
    photoURL: user.photoURL,
    isAnonymous: user.isAnonymous,
    emailVerified: user.emailVerified,
    providerIds: user.providerData.map((p) => p.providerId),
  };
}

/** Firebase's `auth/*` codes and the kit's typed code each one maps to. */
const FIREBASE_CODES: Record<string, AuthErrorCode> = {
  "auth/too-many-requests": "rate-limited",
  "auth/invalid-credential": "invalid-credential",
  "auth/wrong-password": "invalid-credential",
  "auth/invalid-email": "invalid-credential",
  "auth/email-already-in-use": "email-in-use",
  "auth/weak-password": "weak-password",
  "auth/user-not-found": "user-not-found",
  "auth/requires-recent-login": "requires-recent-login",
  "auth/network-request-failed": "network",
  "auth/popup-closed-by-user": "cancelled",
  "auth/cancelled-popup-request": "cancelled",
  "auth/user-cancelled": "cancelled",
};

export function mapFirebaseAuthError(error: unknown): AuthError {
  if (error instanceof AuthError) return error;
  const code = FIREBASE_CODES[errorCode(error)];
  if (code) return new AuthError(code);
  return new AuthError("unknown", error instanceof Error ? error.message : String(error));
}

/** Produces an OAuth credential interactively (e.g. launchWebAuthFlow). */
export interface InteractiveCredentialProvider {
  getCredential(): Promise<AuthCredential>;
}

export interface AuthStrategyOptions {
  interactive: InteractiveCredentialProvider;
}

/**
 * Link-conflict detection. Linking an interactive credential to an
 * anonymous user fails with one of these when the credential already belongs
 * to an existing account — the correct recovery is signing into that account
 * (the anonymous session's local data stays behind; document this in the UX).
 */
export function isLinkConflict(error: unknown): boolean {
  const code = errorCode(error);
  return (
    code === "auth/credential-already-in-use" ||
    code === "auth/email-already-in-use" ||
    code === "auth/provider-already-linked" ||
    code === "auth/account-exists-with-different-credential"
  );
}

export function createAuthStrategy(auth: Auth, options: AuthStrategyOptions): AuthStrategy {
  const ready = () => auth.authStateReady();

  return {
    ready,

    async signIn() {
      try {
        await ready();
        const credential = await options.interactive.getCredential();

        // An anonymous session upgrades in place — linking preserves
        // the uid, so entitlements/usage keyed on it survive the upgrade.
        const current = auth.currentUser;
        if (current?.isAnonymous) {
          try {
            const result = await linkWithCredential(current, credential);
            return toAuthUser(result.user);
          } catch (error) {
            if (!isLinkConflict(error)) throw error;
            // The credential already has an account — sign into it instead.
          }
        }

        const result = await signInWithCredential(auth, credential);
        return toAuthUser(result.user);
      } catch (error) {
        throw mapFirebaseAuthError(error);
      }
    },

    async signInAnonymously() {
      try {
        await ready();
        const result = await firebaseSignInAnonymously(auth);
        return toAuthUser(result.user);
      } catch (error) {
        throw mapFirebaseAuthError(error);
      }
    },

    async signOut() {
      await ready();
      await firebaseSignOut(auth);
    },

    async getUser() {
      await ready();
      return auth.currentUser ? toAuthUser(auth.currentUser) : null;
    },

    async getToken(forceRefresh = false) {
      await ready();
      const current = auth.currentUser;
      return current ? current.getIdToken(forceRefresh) : null;
    },

    onAuthStateChanged(listener) {
      // The id-token listener, not Firebase's onAuthStateChanged: that one
      // fires only when the uid changes, and linking a guest keeps its uid,
      // so an upgraded guest would stay anonymous in storage until the
      // worker restarted. Token refreshes re-deliver the same user (an
      // identical storage write fires no change event).
      return onIdTokenChanged(auth, (user) => {
        listener(user ? toAuthUser(user) : null);
      });
    },
  };
}
