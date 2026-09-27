import { useState, useSyncExternalStore } from "react";
import { defineStorageView } from "@extensionstart/core-ext";
import type { AuthUser } from "@extensionstart/core-auth";
import { sendMessage } from "@/utils/messaging";

interface AuthView {
  loading: boolean;
  user: AuthUser | null;
}

// background/auth.ts is the single writer of storage.local.user; the UI only
// reads it. Sign-in and sign-out are background messages.
const authView = defineStorageView<AuthView>(
  "user",
  (raw) => ({ loading: false, user: (raw as AuthUser | undefined) ?? null }),
  { initial: { loading: true, user: null } },
);

// False while the backend config is still the placeholders: the sign-in form
// gives way to the "Connect your project" notice. A missing value counts as
// configured, so a real build never flashes the notice while it loads.
const configuredView = defineStorageView<boolean>("backendConfigured", (raw) => raw !== false);

/** The user closed the sign-in window: AuthError code "cancelled", carried across the message bus. */
function isCancel(err: unknown): boolean {
  return typeof err === "object" && err !== null && (err as { code?: unknown }).code === "cancelled";
}

/**
 * Google sign-in for a button: its pending state, and `start()` resolves
 * with a readable error, or null on success. A closed Google window is a
 * choice, not an error, so it resolves null too.
 */
export function useGoogleSignIn() {
  const [pending, setPending] = useState(false);
  const start = async (): Promise<string | null> => {
    setPending(true);
    try {
      await sendMessage("signIn");
      return null;
    } catch (err) {
      return isCancel(err) ? null : err instanceof Error ? err.message : String(err);
    } finally {
      setPending(false);
    }
  };
  return { start, pending };
}

/** The signed-in user and whether the backend is configured. */
const useAuth = () => {
  const { user, loading } = useSyncExternalStore(authView.subscribe, authView.getSnapshot);
  const backendConfigured = useSyncExternalStore(configuredView.subscribe, configuredView.getSnapshot);
  return { user, loading, backendConfigured };
};

export default useAuth;
