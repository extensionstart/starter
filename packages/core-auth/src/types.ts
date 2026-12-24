/** The user as app code sees it on every stack, never a backend SDK's raw user object. */
export interface AuthUser {
  uid: string;
  email: string | null;
  displayName: string | null;
  photoURL: string | null;
  isAnonymous: boolean;
  emailVerified: boolean;
  providerIds: string[];
}

/**
 * The one auth surface app code talks to. Each stack implements it, so the
 * wizard can swap backends without touching UI or background code.
 */
export interface AuthStrategy {
  /**
   * Interactive sign-in (Google, in the kit). An anonymous user is linked in
   * place and keeps the uid; when the Google account already has an account
   * of its own, this signs into that account instead.
   */
  signIn(): Promise<AuthUser>;
  signInAnonymously(): Promise<AuthUser>;
  /** Ends the session in this browser only. Logout everywhere is the backend's POST /auth/revoke. */
  signOut(): Promise<void>;
  getUser(): Promise<AuthUser | null>;
  /**
   * The token for backend calls, or null when signed out. Background only:
   * UI code calls the backend through background messages. `forceRefresh`
   * mints a new token, which picks up changed claims (the paid flag).
   */
  getToken(forceRefresh?: boolean): Promise<string | null>;
  onAuthStateChanged(listener: (user: AuthUser | null) => void): () => void;
  /** Resolves once the SDK has restored the persisted session after a worker wake. */
  ready(): Promise<void>;
}

/** What each typed error says when the code that throws it passes no message. */
const AUTH_ERROR_MESSAGES = {
  "rate-limited": "Too many attempts. Try again in a few minutes.",
  "invalid-credential": "Invalid email or password.",
  "email-in-use": "An account with this email already exists.",
  "email-not-confirmed": "Confirm your email first: open the link we sent you.",
  "weak-password": "Choose a different password with at least 6 characters.",
  "invalid-code": "That code is wrong or has expired. Send a new one.",
  "user-not-found": "No account found with this email.",
  cancelled: "Sign-in was cancelled.",
  "requires-recent-login": "Sign in again to continue.",
  network: "Network error. Check the connection and try again.",
  unknown: "Something went wrong. Try again.",
};

export type AuthErrorCode = keyof typeof AUTH_ERROR_MESSAGES;

export class AuthError extends Error {
  readonly code: AuthErrorCode;
  constructor(code: AuthErrorCode, message = AUTH_ERROR_MESSAGES[code]) {
    super(message);
    this.name = "AuthError";
    this.code = code;
  }
}

/** The SDK's own error code (Firebase's `auth/...` or GoTrue's snake_case), or "" when there is none. */
export function errorCode(error: unknown): string {
  return typeof error === "object" && error !== null && "code" in error ? String(error.code) : "";
}
