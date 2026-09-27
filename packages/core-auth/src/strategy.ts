/**
 * The AuthStrategy on Firebase. Where the interactive credential comes from
 * is pluggable (googleWebAuthFlow, or the offscreen popup fallback); the
 * session, tokens and state handling are shared.
 *
 * Every call waits for `auth.authStateReady()`. After a service-worker wake,
 * Firebase needs a moment to restore the persisted session, and a check that
 * runs before that sees a signed-out user who is really signed in. Needs
 * firebase 10.4 or later (authStateReady and the web-extension persistence
 * fixes); the kit pins ^12.
 */
import {
  linkWithCredential,
  onIdTokenChanged,
  signInAnonymously as firebaseSignInAnonymously,
  signInWithCredential,
  signOut as firebaseSignOut,
  type Auth,
  type AuthCredential,
  type User as FirebaseUser,
} from "firebase/auth/web-extension";
import { AuthError, errorCode, type AuthErrorCode, type AuthStrategy, type AuthUser } from "./types";

/** The kit's AuthUser from a Firebase user. */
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

/** Produces an OAuth credential interactively, for example through launchWebAuthFlow. */
export interface InteractiveCredentialProvider {
  getCredential(): Promise<AuthCredential>;
}

export interface AuthStrategyOptions {
  interactive: InteractiveCredentialProvider;
}

/**
 * True when linking a credential to a guest failed because the credential
 * already belongs to an account. The recovery is signing into that account;
 * the guest's data stays with the guest uid, so say so in your UX.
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

        // A guest upgrades in place: linking keeps the uid, so everything
        // keyed on it survives the upgrade.
        const current = auth.currentUser;
        if (current?.isAnonymous) {
          try {
            const result = await linkWithCredential(current, credential);
            return toAuthUser(result.user);
          } catch (error) {
            if (!isLinkConflict(error)) throw error;
            // The credential already has an account: sign into it instead.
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
      // fires only when the uid changes, and linking a guest keeps the uid,
      // so an upgraded guest would stay anonymous in storage until the
      // worker restarted. Token refreshes deliver the same user again, which
      // is harmless (an identical storage write fires no change event).
      return onIdTokenChanged(auth, (user) => {
        listener(user ? toAuthUser(user) : null);
      });
    },
  };
}
