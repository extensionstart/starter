/**
 * The URL settings from .env, read in one place. Each loses a trailing slash,
 * so code can append a path (`${API_URL}/auth/revoke`) however the URL was
 * typed. An unset URL is "".
 */
const withoutTrailingSlash = (url: string | undefined): string => (url ?? "").replace(/\/+$/, "");

/** Your deployed API (WXT_API_URL). */
export const API_URL = withoutTrailingSlash(import.meta.env.WXT_API_URL);
// module:backend-firebase:start
/** Your Firebase Hosting origin (WXT_FIREBASE_HOSTING_URL): the sign-in fallback, return and uninstall pages. */
export const FIREBASE_HOSTING_URL = withoutTrailingSlash(import.meta.env.WXT_FIREBASE_HOSTING_URL);
// module:backend-firebase:end
// module:backend-supabase:start
/** Your Supabase project URL (WXT_SUPABASE_URL): it serves the checkout return pages and the auth callback. */
export const SUPABASE_URL = withoutTrailingSlash(import.meta.env.WXT_SUPABASE_URL);
// module:backend-supabase:end
