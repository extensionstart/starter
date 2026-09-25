import { useState } from "react";
import { Button, TextField } from "@extensionstart/ui";
import { sendMessage } from "@/utils/messaging";

interface ResetCodeFormProps {
  /** Where the reset email went. */
  email: string;
  /** Leaves this step for the sign-in form: "reset" sends a new code, "signin" goes back. */
  onExit: (mode: "reset" | "signin") => void;
}

/**
 * The second step of a password reset on Supabase: the code from the reset
 * email (the kit's Supabase setup sets the template) and the new password.
 * Saving them signs the user in. Firebase clones never render it: their
 * reset email links to a page Firebase hosts.
 */
export default function ResetCodeForm({ email, onExit }: ResetCodeFormProps) {
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await sendMessage("emailConfirmPasswordReset", { email, code, password });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex w-full max-w-sm flex-col gap-3 p-5 text-center">
      <h2 className="text-xl leading-7 font-medium text-foreground">Reset password</h2>
      {/* Neutral on purpose: it never says whether the email has an account. */}
      <p role="status" className="text-sm text-success-foreground">
        If {email} has an account, a code is on its way.
      </p>

      <form onSubmit={handleSubmit} className="flex w-full flex-col gap-3 text-left">
        <TextField
          label="Code from the email"
          value={code}
          onChange={(e) => setCode(e.target.value)}
          inputMode="numeric"
          autoComplete="one-time-code"
          required
        />
        <TextField
          type="password"
          label="New password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          autoComplete="new-password"
          minLength={6}
          required
        />
        <Button type="submit" disabled={busy} className="w-full">
          {busy ? "Please wait…" : "Set password"}
        </Button>
      </form>

      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}

      <div className="flex flex-wrap items-center justify-center">
        <Button variant="ghost" size="sm" onClick={() => onExit("reset")}>
          Send a new code
        </Button>
        <Button variant="ghost" size="sm" onClick={() => onExit("signin")}>
          Back to sign in
        </Button>
      </div>
    </div>
  );
}
