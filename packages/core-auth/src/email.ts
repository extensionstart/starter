/**
 * Email/password flows. Plain Firebase SDK calls through the
 * `web-extension` entrypoint (service-worker safe), gated on authStateReady
 * with Firebase's opaque errors mapped to typed AuthErrors —
 * including `rate-limited` for auth/too-many-requests.
 */
import {
  createUserWithEmailAndPassword,
  EmailAuthProvider,
  linkWithCredential,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  type Auth,
} from "firebase/auth/web-extension";
import { type AuthUser } from "./types";
import { mapFirebaseAuthError, toAuthUser } from "./strategy";

export async function signInWithEmail(auth: Auth, email: string, password: string): Promise<AuthUser> {
  try {
    await auth.authStateReady();
    const result = await signInWithEmailAndPassword(auth, email, password);
    return toAuthUser(result.user);
  } catch (error) {
    throw mapFirebaseAuthError(error);
  }
}

export async function signUpWithEmail(auth: Auth, email: string, password: string): Promise<AuthUser> {
  try {
    await auth.authStateReady();

    // An anonymous session upgrades in place (uid preserved). If the
    // email already has an account this throws `email-in-use` — the UI should
    // steer the user to sign in instead (we never guess at merging accounts).
    const current = auth.currentUser;
    if (current?.isAnonymous) {
      const result = await linkWithCredential(current, EmailAuthProvider.credential(email, password));
      return toAuthUser(result.user);
    }

    const result = await createUserWithEmailAndPassword(auth, email, password);
    return toAuthUser(result.user);
  } catch (error) {
    throw mapFirebaseAuthError(error);
  }
}

export async function sendPasswordReset(auth: Auth, email: string): Promise<void> {
  try {
    await auth.authStateReady();
    await sendPasswordResetEmail(auth, email);
  } catch (error) {
    throw mapFirebaseAuthError(error);
  }
}
