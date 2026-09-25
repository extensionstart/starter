// @extensionstart/core-auth — auth strategies. Shared types here; the
// Firebase implementation below carries backend-firebase markers so a
// Supabase-configured tree prunes it; the Supabase implementation lives at
// the ./supabase subpath.
export { AuthError, type AuthStrategy, type AuthUser } from "./types";
// module:backend-firebase:start
export { createAuthStrategy, type InteractiveCredentialProvider } from "./strategy";
export { googleWebAuthFlow } from "./google";
export { signInWithEmail, signUpWithEmail, sendPasswordReset } from "./email";
// module:backend-firebase:end
