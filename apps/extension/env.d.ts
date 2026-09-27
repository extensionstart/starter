/**
 * The WXT_ variables the extension reads, all bundled and public
 * (.env.example says what each one does). Unset reads as undefined.
 */
interface ImportMetaEnv {
  readonly WXT_API_URL?: string;
  readonly WXT_PREMIUM?: string; // module:billing
  readonly WXT_ANONYMOUS_AUTH?: string;
  /** Always set: wxt.config.ts defines the stack folder this build resolved. */
  readonly WXT_BACKEND: string;
  // module:backend-firebase:start
  readonly WXT_GOOGLE_OAUTH_CLIENT_ID?: string;
  readonly WXT_FIREBASE_HOSTING_URL?: string;
  readonly WXT_FIREBASE_API_KEY?: string;
  readonly WXT_FIREBASE_AUTH_DOMAIN?: string;
  readonly WXT_FIREBASE_PROJECT_ID?: string;
  readonly WXT_FIREBASE_STORAGE_BUCKET?: string;
  readonly WXT_FIREBASE_MESSAGING_SENDER_ID?: string;
  readonly WXT_FIREBASE_APP_ID?: string;
  // module:backend-firebase:end
  // module:backend-supabase:start
  readonly WXT_SUPABASE_URL?: string;
  readonly WXT_SUPABASE_ANON_KEY?: string;
  // module:backend-supabase:end
}
