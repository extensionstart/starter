/**
 * The AuthStrategy on Supabase.
 *
 * Google sign-in runs through Supabase's own authorize endpoint (PKCE)
 * inside chrome.identity.launchWebAuthFlow, then exchanges the returned code
 * for a session. You configure Google once in the Supabase dashboard and add
 * `chrome.identity.getRedirectURL()` to the project's redirect allowlist, so
 * no OAuth client id ships in the extension env.
 *
 * Anonymous-first works as on Firebase: signIn() links the Google identity
 * onto a guest with linkIdentity (uid preserved). When the identity already
 * belongs to another account, it signs into that account instead, never a
 * merge. Linking needs "manual linking" turned on in the Supabase dashboard.
 */
import type { Session, SupabaseClient, User } from "@supabase/supabase-js";
import { AuthError, errorCode, type AuthErrorCode, type AuthStrategy, type AuthUser } from "../types";
import { launchWebAuthFlow } from "../web-auth";

/** The kit's AuthUser from a Supabase user. */
export function toAuthUserFromSupabase(user: User): AuthUser {
  const meta = user.user_metadata as Record<string, unknown>;
  const readString = (key: string): string | null => {
    const value = meta[key];
    return typeof value === "string" && value.length > 0 ? value : null;
  };
  const providers = (user.app_metadata as { providers?: unknown }).providers;
  return {
    uid: user.id,
    // Anonymous users carry email: "". Every stack reports that as null.
    email: user.email ? user.email : null,
    displayName: readString("full_name") ?? readString("name"),
    photoURL: readString("avatar_url") ?? readString("picture"),
    isAnonymous: user.is_anonymous ?? false,
    emailVerified: user.email_confirmed_at != null,
    providerIds: Array.isArray(providers) ? providers.filter((p): p is string => typeof p === "string") : [],
  };
}

/** GoTrue's error codes and the kit's typed code each one maps to. */
const SUPABASE_CODES: Record<string, AuthErrorCode> = {
  invalid_credentials: "invalid-credential",
  validation_failed: "invalid-credential",
  email_exists: "email-in-use",
  user_already_exists: "email-in-use",
  identity_already_exists: "email-in-use",
  email_not_confirmed: "email-not-confirmed",
  weak_password: "weak-password",
  same_password: "weak-password",
  // GoTrue answers otp_expired for a wrong code and an old one alike.
  otp_expired: "invalid-code",
  user_not_found: "user-not-found",
  over_request_rate_limit: "rate-limited",
  over_email_send_rate_limit: "rate-limited",
};

export function mapSupabaseAuthError(error: unknown): AuthError {
  if (error instanceof AuthError) return error;
  const code = SUPABASE_CODES[errorCode(error)];
  if (code) return new AuthError(code);
  const message = error instanceof Error ? error.message : String(error);
  if (error instanceof TypeError || /fetch|network/i.test(message)) return new AuthError("network");
  return new AuthError("unknown", message);
}

/** Pull the PKCE code out of the redirect, surfacing GoTrue's error params. */
function parseAuthCode(redirectUrl: string): string {
  const query = new URL(redirectUrl).searchParams;
  const code = query.get("code");
  if (code !== null && code.length > 0) return code;
  const conflictCode = query.get("error_code") ?? "";
  // The user said no on Google's own screen. Supabase's refusals carry an error_code.
  if (query.get("error") === "access_denied" && conflictCode === "") throw new AuthError("cancelled");
  const description = query.get("error_description") ?? query.get("error") ?? "no code in redirect";
  throw conflictCode === "identity_already_exists"
    ? Object.assign(new Error(description), { code: conflictCode })
    : new AuthError("unknown", `OAuth error: ${description}`);
}

export function createSupabaseAuthStrategy(client: SupabaseClient): AuthStrategy {
  // getSession() waits until the client has restored the persisted session,
  // so one cached call does what authStateReady() does on Firebase: no read
  // after a service-worker wake sees a signed-out user who is signed in.
  let readyPromise: Promise<void> | null = null;
  const ready = () => {
    readyPromise ??= client.auth.getSession().then(() => undefined);
    return readyPromise;
  };

  async function currentSession(): Promise<Session | null> {
    const { data, error } = await client.auth.getSession();
    if (error) throw mapSupabaseAuthError(error);
    return data.session;
  }

  async function getUser(): Promise<AuthUser | null> {
    await ready();
    const session = await currentSession();
    return session ? toAuthUserFromSupabase(session.user) : null;
  }

  // The redirect must be on the Supabase project's redirect allowlist.
  const oauth = () => ({
    provider: "google" as const,
    options: {
      redirectTo: chrome.identity.getRedirectURL(),
      skipBrowserRedirect: true,
      // Always show Google's account chooser, so a user who signed out can
      // pick another account.
      queryParams: { prompt: "select_account" },
    },
  });

  /** Run an authorize URL through chrome.identity and exchange the code. */
  async function completeOAuth(url: string | null): Promise<AuthUser> {
    if (url === null) throw new AuthError("unknown", "Supabase returned no authorize URL");
    const code = parseAuthCode(await launchWebAuthFlow(url));
    const { data, error } = await client.auth.exchangeCodeForSession(code);
    if (error) throw error;
    if (!data.session?.user) throw new AuthError("unknown", "Code exchange returned no session");
    return toAuthUserFromSupabase(data.session.user);
  }

  async function oauthSignIn(): Promise<AuthUser> {
    const { data, error } = await client.auth.signInWithOAuth(oauth());
    if (error) throw error;
    return completeOAuth(data.url);
  }

  async function oauthLink(): Promise<AuthUser> {
    const { data, error } = await client.auth.linkIdentity(oauth());
    if (error) throw error;
    return completeOAuth(data.url);
  }

  return {
    ready,

    async signIn() {
      try {
        await ready();

        // A guest upgrades in place: linking keeps the uid, so entitlements
        // and usage keyed on it survive.
        const session = await currentSession();
        if (session?.user.is_anonymous === true) {
          try {
            return await oauthLink();
          } catch (error) {
            // identity_already_exists: the Google identity has an account of
            // its own, so sign into that one instead.
            if (errorCode(error) !== "identity_already_exists") throw mapSupabaseAuthError(error);
          }
        }

        return await oauthSignIn();
      } catch (error) {
        throw mapSupabaseAuthError(error);
      }
    },

    async signInAnonymously() {
      try {
        await ready();
        const { data, error } = await client.auth.signInAnonymously();
        if (error) throw error;
        if (!data.user) throw new AuthError("unknown", "Anonymous sign-in returned no user");
        return toAuthUserFromSupabase(data.user);
      } catch (error) {
        throw mapSupabaseAuthError(error);
      }
    },

    async signOut() {
      await ready();
      // This browser only, as on every stack. Logout everywhere is the
      // backend's POST /auth/revoke, which the app calls before this. An
      // error in the answer means the server was not told (offline): the
      // session on this browser is gone either way.
      await client.auth.signOut({ scope: "local" });
    },

    getUser,

    async getToken(forceRefresh = false) {
      await ready();
      if (forceRefresh) {
        // A new JWT picks up a changed app_metadata.paid.
        const { data, error } = await client.auth.refreshSession();
        if (error) throw mapSupabaseAuthError(error);
        return data.session?.access_token ?? null;
      }
      const session = await currentSession();
      return session?.access_token ?? null;
    },

    onAuthStateChanged(listener) {
      const { data } = client.auth.onAuthStateChange((event, session) => {
        if (event !== "INITIAL_SESSION") return listener(session ? toAuthUserFromSupabase(session.user) : null);
        // The first event reports null both for a signed-out browser and for
        // a session it could not refresh offline. getUser() rejects for the
        // second, and that user stays signed in.
        void getUser().then(listener, () => undefined);
      });
      return () => data.subscription.unsubscribe();
    },
  };
}
