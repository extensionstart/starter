/**
 * Shared-session AuthStrategy — the extension rides ONE cookie session on
 * your website (the Grammarly model), with better-auth as the reference
 * server. The website owns sign-in and account creation; the extension:
 *
 * - reads state from `GET {apiUrl}/get-session` with credentials:"include",
 * - opens your sign-in page in a tab and resolves when the session cookie
 *   lands,
 * - signs out with `POST {apiUrl}/sign-out`, which kills the session
 *   everywhere by construction (one cookie, one session).
 *
 * Adopting it requires three things the standalone strategies do not:
 * 1. manifest: the `cookies` permission + a host permission for your site
 *    (add them with this feature, never ahead of it),
 * 2. better-auth server config: the extension origin
 *    (`chrome-extension://<id>`) in `trustedOrigins`,
 * 3. API calls carry the cookie, not a bearer token: fetch your site with
 *    credentials:"include"; getToken() here always returns null.
 *
 * Create the strategy at the TOP LEVEL of the background so the cookie
 * watcher registers synchronously on every service-worker wake.
 */
import { AuthError, type AuthStrategy, type AuthUser } from "./types";

/** The relevant slice of better-auth's get-session response. */
interface SharedSessionResponse {
  user?: {
    id: string;
    email?: string | null;
    name?: string | null;
    image?: string | null;
    emailVerified?: boolean;
  } | null;
}

export function toAuthUserFromSharedSession(user: NonNullable<SharedSessionResponse["user"]>): AuthUser {
  return {
    uid: user.id,
    email: user.email || null,
    displayName: user.name || null,
    photoURL: user.image || null,
    isAnonymous: false,
    emailVerified: user.emailVerified === true,
    providerIds: [],
  };
}

export interface SharedSessionConfig {
  /** better-auth base URL, e.g. "https://app.example.com/api/auth". */
  apiUrl: string;
  /** The page a sign-in opens, e.g. "https://app.example.com/sign-in". */
  signInUrl: string;
  /** Session cookie to watch. better-auth's default name is
   * "better-auth.session_token" (a custom cookie prefix changes it). */
  cookieName?: string;
  /** Give up on an interactive sign-in after this long. @default 300000 */
  signInTimeoutMs?: number;
  /** Injectable for tests. @default fetch */
  fetchFn?: typeof fetch;
  /** Injectable for tests. @default chrome.tabs.create */
  openSignInPage?: (url: string) => Promise<void>;
  /**
   * Injectable for tests. The default registers chrome.cookies.onChanged
   * (requires the `cookies` permission) and calls back on any change to
   * `cookieName` so state follows the website in near real time.
   */
  watchCookie?: (cookieName: string, onChange: () => void) => void;
}

const DEFAULT_COOKIE = "better-auth.session_token";

export function createSharedSessionStrategy(config: SharedSessionConfig): AuthStrategy {
  const fetchFn = config.fetchFn ?? fetch;
  const cookieName = config.cookieName ?? DEFAULT_COOKIE;
  const timeoutMs = config.signInTimeoutMs ?? 300_000;

  const listeners = new Set<(user: AuthUser | null) => void>();
  let lastUser: AuthUser | null = null;
  let lastKey = "";

  function emit(user: AuthUser | null): void {
    const key = user === null ? "" : JSON.stringify(user);
    lastUser = user;
    if (key === lastKey) return;
    lastKey = key;
    for (const listener of listeners) listener(user);
  }

  async function fetchSession(): Promise<AuthUser | null> {
    let response: Response;
    try {
      response = await fetchFn(`${config.apiUrl}/get-session`, {
        credentials: "include",
        headers: { Accept: "application/json" },
      });
    } catch {
      throw new AuthError("network");
    }
    if (!response.ok) {
      throw new AuthError("unknown", `get-session failed (${response.status})`);
    }
    const body = (await response.json().catch(() => null)) as SharedSessionResponse | null;
    return body?.user ? toAuthUserFromSharedSession(body.user) : null;
  }

  /** Refresh from the server; emits only real state changes. Session-read
   * failures keep the last known state (offline grace) instead of flapping
   * every surface to signed-out. */
  async function refresh(): Promise<AuthUser | null> {
    try {
      const user = await fetchSession();
      emit(user);
      return user;
    } catch {
      return lastUser;
    }
  }

  // The cookie watcher is the push channel: the website signing in or out
  // (any tab, any device via cookie expiry) flips the extension with it.
  const watchCookie =
    config.watchCookie ??
    ((name: string, onChange: () => void) => {
      chrome.cookies.onChanged.addListener(({ cookie }) => {
        if (cookie.name === name) onChange();
      });
    });
  watchCookie(cookieName, () => void refresh());

  let readyPromise: Promise<void> | null = null;
  const ready = () => {
    readyPromise ??= refresh().then(() => undefined);
    return readyPromise;
  };

  const openSignInPage =
    config.openSignInPage ??
    (async (url: string) => {
      await chrome.tabs.create({ url });
    });

  /** Resolve as soon as a refresh produces a signed-in user. */
  function nextSignedInUser(): Promise<AuthUser> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        listeners.delete(onChange);
        reject(new AuthError("cancelled", "Sign-in timed out. Finish signing in on the website and try again."));
      }, timeoutMs);
      const onChange = (user: AuthUser | null) => {
        if (user === null) return;
        clearTimeout(timer);
        listeners.delete(onChange);
        resolve(user);
      };
      listeners.add(onChange);
    });
  }

  return {
    ready,

    async signIn() {
      await ready();
      if (lastUser !== null) return lastUser;
      const pending = nextSignedInUser();
      await openSignInPage(config.signInUrl);
      return pending;
    },

    async signInAnonymously(): Promise<AuthUser> {
      throw new AuthError(
        "unknown",
        "Anonymous sessions are a standalone-session feature; in the shared-session model the website owns accounts.",
      );
    },

    async signOut() {
      await ready();
      try {
        await fetchFn(`${config.apiUrl}/sign-out`, {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
        });
      } catch {
        throw new AuthError("network");
      }
      // One cookie, one session: the server cleared it for every surface.
      emit(null);
    },

    async getUser() {
      await ready();
      return lastUser;
    },

    /** Always null: the cookie is the credential. Call your site's API with
     * credentials:"include" instead of a bearer header. */
    async getToken() {
      await ready();
      return null;
    },

    onAuthStateChanged(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
