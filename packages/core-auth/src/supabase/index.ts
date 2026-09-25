// @extensionstart/core-auth/supabase: the AuthStrategy surface on
// supabase-js. Firebase never enters this bundle; the shared types
// (AuthUser, AuthError) come from the package root.
export { createSupabaseAuthStrategy } from "./strategy";
export { signInWithEmail, signUpWithEmail, sendPasswordReset, confirmPasswordReset } from "./email";
