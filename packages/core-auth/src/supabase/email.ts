/**
 * Email/password flows on Supabase, with GoTrue's errors mapped to the kit's
 * typed AuthErrors. confirmPasswordReset is Supabase-only: its reset email
 * carries a code instead of a link.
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
    // A guest upgrades in place: updateUser attaches the email and password
    // to the same user, so the uid is kept. If the email already has an
    // account, this throws `email-in-use` and the UI points the user to sign
    // in instead: accounts are never merged.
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
 * Emails a password reset code. The kit's Supabase setup puts a code
 * (`{{ .Token }}`) in the recovery template instead of the default link,
 * because a link opens a web page and only the extension can finish the
 * reset. confirmPasswordReset takes the code.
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
 * Finishes a reset with the code from the email: verifyOtp (type "recovery")
 * signs the user in, then the new password is saved on that session.
 * Returns the signed-in user. A wrong or expired code throws `invalid-code`.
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
