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

/**
 * Creates the account. A guest gets the email and password in place instead
 * (updateUser), so the uid is kept. An email that already has an account
 * throws `email-in-use` and the UI points the user to sign in: accounts are
 * never merged.
 *
 * Returns null while the address waits to be confirmed: Supabase emailed a
 * link, and signing in works once it is open. Keep "Confirm email" on.
 * Without it anyone can register someone else's address, and when that
 * person later signs in with Google, both share one account.
 */
export async function signUpWithEmail(
  client: SupabaseClient,
  email: string,
  password: string,
): Promise<AuthUser | null> {
  try {
    const { data: sessionData } = await client.auth.getSession();
    if (sessionData.session?.user.is_anonymous === true) {
      const { data, error } = await client.auth.updateUser({ email, password });
      if (error) throw error;
      return data.user.is_anonymous === true ? null : toAuthUserFromSupabase(data.user);
    }

    const { data, error } = await client.auth.signUp({ email, password });
    if (error) throw error;
    // For an address that has an account Supabase reports no error, only a user without identities.
    if (data.user?.identities?.length === 0) throw new AuthError("email-in-use");
    return data.session === null ? null : toAuthUserFromSupabase(data.session.user);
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
