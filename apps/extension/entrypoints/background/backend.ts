/**
 * The contract every backend stack folder satisfies. The stack-agnostic
 * modules (auth.ts and the rest) import `backend` from `#backend`, which
 * resolves to one stack's index.ts at build time (WXT_BACKEND, wxt.config.ts),
 * so only that stack's SDK enters the bundle. Each stack's `backend` is
 * typechecked against this interface.
 */
import type { AuthStrategy, AuthUser } from "@extensionstart/core-auth";
import type { EntitlementSnapshot } from "@extensionstart/core-billing"; // module:billing

export interface Backend {
  /** False while the checked-in config is still the placeholders: nothing touches the network. */
  configured: boolean;
  /** What to fix while `configured` is false, for the console and the sign-in error. */
  setupHint: string;
  strategy: AuthStrategy;
  watchEntitlements(uid: string, onChange: (snapshot: EntitlementSnapshot) => void): () => void; // module:billing
  signInWithEmail(email: string, password: string): Promise<AuthUser>;
  /** null: the stack emailed a link to confirm the address, and signing in works once it is open. */
  signUpWithEmail(email: string, password: string): Promise<AuthUser | null>;
  /** Emails a password reset, the stack's way: a link to a hosted page, or a code to type in. */
  sendPasswordReset(email: string): Promise<void>;
}
