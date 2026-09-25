/**
 * The Supabase twin of createAuthStrategy — the same AuthStrategy surface
 * app code already talks to, so the wizard can swap backends without
 * touching UI or background code.
 *
 * Sign-in mechanics differ from the Firebase strategy on purpose: instead
 * of an extension-owned Google OAuth client, the flow runs through
 * Supabase's own authorize endpoint (PKCE) inside
 * chrome.identity.launchWebAuthFlow, then exchanges the returned code for a
 * session. Buyers configure Google once in the Supabase dashboard and add
 * `chrome.identity.getRedirectURL()` to the project's redirect allowlist —
 * no OAuth client id ships in the extension env at all.
 *
 * Anonymous-first parity: when the current user is anonymous,
 * signIn() links the OAuth identity onto the same user (uid preserved) via
 * linkIdentity; when the identity already belongs to another account, it
 * falls back to signing into that account — never a silent merge. Requires
 * "manual linking" enabled in the Supabase dashboard.
 */
import type { Session, SupabaseClient, User } from "@supabase/supabase-js";
import { AuthError, errorCode, type AuthErrorCode, type AuthStrategy, type AuthUser } from "../types";
import { launchWebAuthFlow } from "../web-auth";

/** Clean user shape from a Supabase user — never the raw internals. */
export function toAuthUserFromSupabase(user: User): AuthUser {
  const meta = user.user_metadata as Record<string, unknown>;
  const readString = (key: string): string | null => {
    const value = meta[key];
    return typeof value === "string" && value.length > 0 ? value : null;
  };
  const providers = (user.app_metadata as { providers?: unknown }).providers;
  return {
    uid: user.id,
    // Anonymous users carry email: "" — normalize to null (Firebase parity).
    email: user.email ? user.email : null,
    displayName: readString("full_name") ?? readString("name"),
    photoURL: readString("avatar_url") ?? readString("picture"),
    isAnonymous: user.is_anonymous ?? false,
    emailVerified: user.email_confirmed_at != null,
    providerIds: Array.isArray(providers) ? providers.filter((p): p is string => typeof p === "string") : [],
  };
}

/** GoTrue's error codes and the kit's typed code each one maps to (the Firebase mapper's taxonomy). */
const SUPABASE_CODES: Record<string, AuthErrorCode> = {
  invalid_credentials: "invalid-credential",
  validation_failed: "invalid-credential",
  email_exists: "email-in-use",
  user_already_exists: "email-in-use",
  identity_already_exists: "email-in-use",
  weak_password: "weak-password",
  same_password: "weak-password",
  // GoTrue answers otp_expired for a wrong code and an old one alike.
  otp_expired: "invalid-code",
  user_not_found: "user-not-found",
  over_request_rate_limit: "rate-limited",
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
  const description = query.get("error_description") ?? query.get("error") ?? "no code in redirect";
  throw conflictCode === "identity_already_exists"
    ? Object.assign(new Error(description), { code: conflictCode })
    : new AuthError("unknown", `OAuth error: ${description}`);
}

export function createSupabaseAuthStrategy(client: SupabaseClient): AuthStrategy {
  // getSession() waits for the client's persisted-session rehydration, so
  // one cached call is the authStateReady() equivalent: no read can see a
  // phantom signed-out state after a service-worker wake.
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

  // The redirect must be on the Supabase project's redirect allowlist.
  const oauth = () => ({
    provider: "google" as const,
    options: {
      redirectTo: chrome.identity.getRedirectURL(),
      skipBrowserRedirect: true,
      // Always show Google's account chooser, like the Firebase paths do, so
      // a user who signed out can pick another account.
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

        // Anonymous-linking parity: an anonymous session upgrades in place — linking
        // preserves the uid, so entitlements/usage keyed on it survive.
        const session = await currentSession();
        if (session?.user.is_anonymous === true) {
          try {
            return await oauthLink();
          } catch (error) {
            // identity_already_exists: the identity has an account of its
            // own, so sign into that one instead.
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
      // Local only, matching the Firebase strategy: logout-everywhere is the
      // backend's POST /auth/revoke (global sign-out), called by the app.
      const { error } = await client.auth.signOut({ scope: "local" });
      if (error) throw mapSupabaseAuthError(error);
    },

    async getUser() {
      await ready();
      const session = await currentSession();
      return session ? toAuthUserFromSupabase(session.user) : null;
    },

    async getToken(forceRefresh = false) {
      await ready();
      if (forceRefresh) {
        // Claims-mirror refresh: a new JWT picks up app_metadata.paid.
        const { data, error } = await client.auth.refreshSession();
        if (error) throw mapSupabaseAuthError(error);
        return data.session?.access_token ?? null;
      }
      const session = await currentSession();
      return session?.access_token ?? null;
    },

    onAuthStateChanged(listener) {
      const { data } = client.auth.onAuthStateChange((_event, session) => {
        listener(session ? toAuthUserFromSupabase(session.user) : null);
      });
      return () => data.subscription.unsubscribe();
    },
  };
}
