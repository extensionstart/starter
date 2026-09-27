// @extensionstart/core-auth/supabase: the AuthStrategy on supabase-js. No
// other stack's SDK enters this bundle; the shared types (AuthUser,
// AuthError) come from the package root.
export { createSupabaseAuthStrategy } from "./strategy";
export { signInWithEmail, signUpWithEmail, sendPasswordReset, confirmPasswordReset } from "./email";
