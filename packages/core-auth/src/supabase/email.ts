/**
 * Email/password flows on Supabase — the same three functions the Firebase
 * module exports, with GoTrue's errors mapped to the kit's typed AuthErrors.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { AuthError, type AuthUser } from "../types";
import { mapSupabaseAuthError, toAuthUserFromSupabase } from "./strategy";

export async function signInWithEmail(client: SupabaseClient, email: string, password: string): Promise<AuthUser> {
  try {
    const { data, error } = await client.auth.signInWithPassword({ email, password });
    if (error) throw error;
    return toAuthUserFromSupabase(data.user);
  } catch (error) {
    throw mapSupabaseAuthError(error);
  }
}

export async function signUpWithEmail(client: SupabaseClient, email: string, password: string): Promise<AuthUser> {
  try {
    // Anonymous-linking parity: an anonymous session upgrades in place (uid preserved)
    // — updateUser attaches the email credential to the same user. If the
    // email already has an account this throws `email-in-use`; the UI
    // steers the user to sign in instead (we never guess at merging).
    const { data: sessionData } = await client.auth.getSession();
    if (sessionData.session?.user.is_anonymous === true) {
      const { data, error } = await client.auth.updateUser({ email, password });
      if (error) throw error;
      return toAuthUserFromSupabase(data.user);
    }

    const { data, error } = await client.auth.signUp({ email, password });
    if (error) throw error;
    if (!data.user) throw new AuthError("unknown", "Sign-up returned no user");
    return toAuthUserFromSupabase(data.user);
  } catch (error) {
    throw mapSupabaseAuthError(error);
  }
}

/**
 * Emails a password reset. The kit's Supabase setup makes the email carry a
 * code (`{{ .Token }}` in the recovery template) instead of the default
 * link: a link lands on a web page, and only this extension could finish
 * the reset. confirmPasswordReset takes the code.
 */
export async function sendPasswordReset(client: SupabaseClient, email: string): Promise<void> {
  try {
    const { error } = await client.auth.resetPasswordForEmail(email);
    if (error) throw error;
  } catch (error) {
    throw mapSupabaseAuthError(error);
  }
}

/**
 * Finishes a reset with the code from the email: the code signs the user
 * in (verifyOtp, type "recovery"), then the new password is saved on that
 * session. Returns the signed-in user.
 */
export async function confirmPasswordReset(
  client: SupabaseClient,
  email: string,
  code: string,
  password: string,
): Promise<AuthUser> {
  try {
    const verified = await client.auth.verifyOtp({ email, token: code.trim(), type: "recovery" });
    if (verified.error) throw verified.error;
    const { data, error } = await client.auth.updateUser({ password });
    if (error) throw error;
    return toAuthUserFromSupabase(data.user);
  } catch (error) {
    throw mapSupabaseAuthError(error);
  }
}
