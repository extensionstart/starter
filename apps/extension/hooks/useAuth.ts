import { useState, useSyncExternalStore } from "react";
import { defineStorageView } from "@extensionstart/core-ext";
import type { AuthUser } from "@extensionstart/core-auth";
import { sendMessage } from "@/utils/messaging";

interface AuthView {
  loading: boolean;
  user: AuthUser | null;
}

// The background's onAuthStateChanged is the single writer of
// storage.local.user; every surface reads it through the one storage-view
// idiom (same as entitlements and the paywall access snapshot).
const authView = defineStorageView<AuthView>(
  "user",
  (raw) => ({ loading: false, user: (raw as AuthUser | undefined) ?? null }),
  { initial: { loading: true, user: null } },
);

// The background auth module publishes whether the backend config is still
// the placeholders; sign-in surfaces swap to the "Connect your project"
// state while false. Absent counts as configured so real builds never flash
// the notice before the key hydrates.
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

/** The signed-in user and whether the backend is configured. Actions are background messages. */
const useAuth = () => {
  const { user, loading } = useSyncExternalStore(authView.subscribe, authView.getSnapshot);
  const backendConfigured = useSyncExternalStore(configuredView.subscribe, configuredView.getSnapshot);
  return { user, loading, backendConfigured };
};

export default useAuth;
