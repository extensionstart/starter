/** Clean user shape exposed to app code — never the raw Firebase internals. */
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
 * The one auth surface app code talks to — implemented by the Firebase
 * strategy (strategy.ts) and the Supabase strategy (supabase/strategy.ts),
 * so the wizard can swap backends without touching UI or background code.
 */
export interface AuthStrategy {
  /** Interactive sign-in via the configured provider flow. */
  signIn(): Promise<AuthUser>;
  signInAnonymously(): Promise<AuthUser>;
  signOut(): Promise<void>;
  getUser(): Promise<AuthUser | null>;
  getToken(forceRefresh?: boolean): Promise<string | null>;
  onAuthStateChanged(listener: (user: AuthUser | null) => void): () => void;
  /** Resolves once the backend has rehydrated persisted state. */
  ready(): Promise<void>;
}

/** What each typed error says when the code that throws it passes no message. */
const AUTH_ERROR_MESSAGES = {
  "rate-limited": "Too many attempts. Try again in a few minutes.",
  "invalid-credential": "Invalid email or password.",
  "email-in-use": "An account with this email already exists.",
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

/** The provider's own error code (Firebase `auth/…`, Supabase snake_case), or "" when there is none. */
export function errorCode(error: unknown): string {
  return typeof error === "object" && error !== null && "code" in error ? String(error.code) : "";
}
