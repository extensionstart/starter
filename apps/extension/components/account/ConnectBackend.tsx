import { Flame } from "lucide-react";

/**
 * Shown in place of the sign-in form while the backend is unconfigured
 * (the background auth module publishes the flag). A sign-in form would
 * only fail here — this points at the 5-minute fix instead, and disappears
 * on its own once the project is connected.
 *
 * Copy follows the build's backend (WXT_BACKEND). Both variants stay in
 * source on purpose — the selector must survive pruning either stack, and
 * ten lines of the other stack's copy are cheaper than a broken ternary;
 * the bundler drops the dead branch from builds anyway.
 */
export default function ConnectBackend() {
  const copy =
    import.meta.env.WXT_BACKEND === "supabase"
      ? {
          title: "Connect your Supabase project",
          body: (
            <>
              Sign-in turns on once you set <code className="text-xs text-foreground">WXT_SUPABASE_URL</code> and{" "}
              <code className="text-xs text-foreground">WXT_SUPABASE_ANON_KEY</code> in{" "}
              <code className="text-xs text-foreground">.env</code> and rebuild. Everything else already works.
            </>
          ),
        }
      : {
          title: "Connect your Firebase project",
          body: (
            <>
              Sign-in turns on once you paste your Firebase web config into{" "}
              <code className="text-xs text-foreground">utils/firebase.ts</code>. Everything else already works.
            </>
          ),
        };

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
