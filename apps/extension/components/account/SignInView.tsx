import { useState } from "react";
import { Loader2 } from "lucide-react";
import { Button, TextField } from "@extensionstart/ui";
import ResetCodeForm from "@/components/account/ResetCodeForm"; // module:backend-supabase
import { useGoogleSignIn } from "@/hooks/useAuth";
import { siteConfig } from "@/site.config";
import { sendMessage } from "@/utils/messaging";

/** Your privacy policy; empty drops the consent line (never someone else's policy). */
const privacyUrl: string = siteConfig.urls.privacy;

type EmailMode = "signin" | "signup" | "reset";

/** Bundled Google "G" — never load assets from a CDN in an extension. */
function GoogleLogo() {
  return (
    <svg viewBox="0 0 48 48" className="h-5 w-5" aria-hidden="true">
      <path
        fill="#EA4335"
        d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
      />
      <path
        fill="#4285F4"
        d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
      />
      <path
        fill="#FBBC05"
        d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
      />
      <path
        fill="#34A853"
        d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
      />
    </svg>
  );
}

/**
 * The sign-in form: Google, or email and password. It opens on "Create
 * account", because whoever meets it in a freshly installed extension is
 * almost always new; "Sign in" is one click away, and the Google button
 * works for both. Chrome's password manager neither saves nor fills
 * passwords on extension pages, so Google is the one-click way in.
 */
export default function SignInView() {
  const google = useGoogleSignIn();
  const [mode, setMode] = useState<EmailMode>("signup");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [codeSentTo, setCodeSentTo] = useState<string | null>(null); // module:backend-supabase

  const handleGoogleClick = async () => {
    setError(null);
    setError(await google.start());
  };

  const switchMode = (next: EmailMode) => {
    setMode(next);
    setError(null);
    setNotice(null);
  };

  // A rejection carries a readable message (core-auth maps invalid
  // credentials, rate limits and weak passwords).
  const handleEmailSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      if (mode === "signup") await sendMessage("emailSignUp", { email, password });
      else if (mode === "signin") await sendMessage("emailSignIn", { email, password });
      else {
        await sendMessage("emailPasswordReset", { email });
        // module:backend-supabase:start
        if (import.meta.env.WXT_BACKEND === "supabase") {
          setCodeSentTo(email);
          return;
        }
        // module:backend-supabase:end
        setNotice("Password reset email sent. Check your inbox.");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  // module:backend-supabase:start
  // Supabase hosts no reset page, so its reset email carries a code: the next step takes it.
  if (codeSentTo !== null) {
    const exit = (next: EmailMode) => {
      setCodeSentTo(null);
      switchMode(next);
    };
    return <ResetCodeForm email={codeSentTo} onExit={exit} />;
  }
  // module:backend-supabase:end

  // The title, an outlined Google button (Google's neutral label), outlined
  // text fields with floating labels, a filled submit, and text buttons to
  // switch mode. Sized so the guest Account tab fits a 600px popup.
  return (
    <div className="flex w-full max-w-sm flex-col gap-3 p-5 text-center">
      <h2 className="text-xl leading-7 font-medium text-foreground">
        {mode === "signup" ? "Create account" : mode === "reset" ? "Reset password" : "Sign in"}
      </h2>

      <Button
        variant="outline"
        onClick={() => void handleGoogleClick()}
        disabled={busy || google.pending}
        className="w-full gap-3 border-input text-foreground"
      >
        {google.pending ? <Loader2 className="size-5 animate-spin" aria-hidden="true" /> : <GoogleLogo />}
        {google.pending ? "Waiting for Google…" : "Continue with Google"}
      </Button>

      <div className="flex w-full items-center gap-3 text-xs text-muted-foreground">
        <span className="h-px flex-1 bg-border" />
        or
        <span className="h-px flex-1 bg-border" />
      </div>

      <form onSubmit={handleEmailSubmit} className="flex w-full flex-col gap-3 text-left">
        <TextField
          type="email"
          label="Email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          autoComplete="email"
          required
        />
        {mode !== "reset" && (
          <TextField
            type="password"
            label="Password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete={mode === "signin" ? "current-password" : "new-password"}
            minLength={6}
            required
          />
        )}
        <Button type="submit" disabled={busy} className="w-full">
          {busy
            ? "Please wait…"
            : mode === "signup"
              ? "Create account"
              : mode === "reset"
                ? "Send reset email"
                : "Sign in"}
        </Button>
      </form>

      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="text-sm text-success-foreground">
          {notice}
        </p>
      )}

      {/* One row: in Sign in mode its two actions sit side by side, so the
          guest Account tab stays inside the 600px popup. */}
      <div className="flex flex-wrap items-center justify-center">
        {mode === "signup" && (
          <Button variant="ghost" size="sm" onClick={() => switchMode("signin")}>
            Already have an account? Sign in
          </Button>
        )}
        {mode === "signin" && (
          <>
            <Button variant="ghost" size="sm" onClick={() => switchMode("signup")}>
              Create account
            </Button>
            <Button variant="ghost" size="sm" onClick={() => switchMode("reset")}>
              Forgot password?
            </Button>
          </>
        )}
        {mode === "reset" && (
          <Button variant="ghost" size="sm" onClick={() => switchMode("signin")}>
            Back to sign in
          </Button>
        )}
      </div>

      {privacyUrl && (
        <p className="text-xs text-muted-foreground">
          By continuing, you agree to our{" "}
          <a
            href={privacyUrl}
            target="_blank"
            rel="noreferrer"
            className="text-primary underline-offset-2 hover:underline"
          >
            Privacy Policy
          </a>
        </p>
      )}
    </div>
  );
}
