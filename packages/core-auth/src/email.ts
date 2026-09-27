/**
 * Email/password flows on Firebase. Each call waits for authStateReady (see
 * strategy.ts) and turns Firebase's errors into typed AuthErrors.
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

    // A guest upgrades in place and keeps the uid. If the email already has
    // an account, this throws `email-in-use` and the UI points the user to
    // sign in instead: accounts are never merged.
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
