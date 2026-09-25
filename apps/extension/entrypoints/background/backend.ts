/**
 * What a backend stack gives the stack-agnostic background modules (auth.ts,
 * billing.ts, usage-events.ts). `#backend` resolves to firebase/index.ts or
 * supabase/index.ts at build time (WXT_BACKEND, wxt.config.ts), so exactly
 * one stack's SDK enters the bundle; both export a `backend` that satisfies
 * this, so a change here is typechecked against both.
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
  signUpWithEmail(email: string, password: string): Promise<AuthUser>;
  /** Firebase emails a link to its hosted reset page; Supabase emails a code. */
  sendPasswordReset(email: string): Promise<void>;
}
