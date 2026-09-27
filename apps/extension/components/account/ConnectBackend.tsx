import { type ReactNode } from "react";
import { Flame } from "lucide-react";

/** The notice per backend stack; the build's stack (WXT_BACKEND) picks one. */
const NOTICES: Record<string, { title: string; body: ReactNode }> = {
  // module:backend-firebase:start
  firebase: {
    title: "Connect your Firebase project",
    body: (
      <>
        Sign-in turns on once you paste your Firebase web config into{" "}
        <code className="text-xs text-foreground">utils/firebase.ts</code>. Everything else already works.
      </>
    ),
  },
  // module:backend-firebase:end
  // module:backend-supabase:start
  supabase: {
    title: "Connect your Supabase project",
    body: (
      <>
        Sign-in turns on once you set <code className="text-xs text-foreground">WXT_SUPABASE_URL</code> and{" "}
        <code className="text-xs text-foreground">WXT_SUPABASE_ANON_KEY</code> in{" "}
        <code className="text-xs text-foreground">.env</code> and rebuild. Everything else already works.
      </>
    ),
  },
  // module:backend-supabase:end
};

/**
 * Shown in place of the sign-in form while the backend is not configured
 * (background/auth.ts publishes the flag). A sign-in form could only fail,
 * so this points at the fix instead, and goes away on its own once the
 * project is connected.
 */
export default function ConnectBackend() {
  const copy = NOTICES[import.meta.env.WXT_BACKEND];
  if (copy === undefined) return null;

  return (
    <div className="flex w-full max-w-sm flex-col items-center gap-4 p-6 text-center">
      <Flame className="size-8 text-primary" aria-hidden="true" />
      <h2 className="text-xl leading-7 font-medium text-foreground">{copy.title}</h2>
      <p className="text-sm text-muted-foreground">{copy.body}</p>
      <a
        href="https://extensionstart.com/docs/guides/auth/"
        target="_blank"
        rel="noreferrer"
        className="text-sm font-medium text-primary underline-offset-2 hover:underline"
      >
        Open the auth setup guide
      </a>
    </div>
  );
}
