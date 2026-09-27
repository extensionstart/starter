// @extensionstart/core-auth: the auth strategies and their shared types.
// module:backend-firebase:start
// The Firebase strategy is exported below.
// module:backend-firebase:end
// module:backend-supabase:start
// The Supabase strategy lives at the ./supabase subpath.
// module:backend-supabase:end
export { AuthError, type AuthStrategy, type AuthUser } from "./types";
// module:backend-firebase:start
export { createAuthStrategy, type InteractiveCredentialProvider } from "./strategy";
export { googleWebAuthFlow } from "./google";
export { signInWithEmail, signUpWithEmail, sendPasswordReset } from "./email";
// module:backend-firebase:end
