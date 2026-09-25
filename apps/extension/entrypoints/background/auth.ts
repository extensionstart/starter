/**
 * Auth on either backend stack: the single writer of storage.local.user and
 * storage.local.backendConfigured, the anonymous-first guest, and the
 * sign-in messages. The stack (firebase/ or supabase/, via #backend)
 * supplies the AuthStrategy and the email flows.
 */
import { backend } from "#backend";
import { onMessage } from "@/utils/messaging";

const { strategy } = backend;
const API_URL = import.meta.env.WXT_API_URL;

// Boot-with-placeholders guard: publish the flag for the UI and log the
// setup step ONCE. Every network path (here, the entitlement and broadcast
// mirrors) checks `backend.configured` and no-ops until the config is real.
void browser.storage.local.set({ backendConfigured: backend.configured });
if (!backend.configured) {
  console.info(
    `[ExtensionStart] ${backend.setupHint} Sign-in, billing, and broadcasts are disabled until then; everything else works.`,
  );
}

/** Thrown by the sign-in handlers while the placeholder config is in place. */
function assertConfigured(): void {
  if (!backend.configured) throw new Error(backend.setupHint);
}

// Single source of truth for the UI's user snapshot. Registered at top
// level, it fires once the SDK rehydrates its session on every worker wake,
// so storage.local's `user` never goes stale across restarts.
strategy.onAuthStateChanged((user) => {
  if (user) void browser.storage.local.set({ user });
  else void browser.storage.local.remove("user");
});

// Anonymous-first. With WXT_ANONYMOUS_AUTH=true every install gets a guest
// uid right away (paywall usage attributes to it); interactive sign-in
// upgrades it in place by linking, so the uid, entitlements and counters
// survive. Runs after rehydration, so an existing session is kept.
const ANONYMOUS_AUTH = import.meta.env.WXT_ANONYMOUS_AUTH === "true";
if (ANONYMOUS_AUTH && backend.configured) {
  void strategy
    .ready()
    .then(async () => {
      if ((await strategy.getUser()) === null) await strategy.signInAnonymously();
    })
    .catch((error: unknown) => {
      console.error("Anonymous sign-in failed:", error);
    });
}

/* ---------------- message handlers (top-level) ---------------- */

onMessage("signIn", () => {
  assertConfigured();
  return strategy.signIn();
});

onMessage("signOut", async () => {
  // Logout-everywhere: revoke the account's sessions first (best-effort), so
  // other devices lose access when their tokens expire, then sign out here.
  // Anonymous guests have nothing to revoke.
  const user = await strategy.getUser();
  if (API_URL && user && !user.isAnonymous) {
    try {
      const token = await strategy.getToken();
      if (token) {
        const response = await fetch(`${API_URL}/auth/revoke`, {
          method: "POST",
          headers: { Authorization: `Bearer ${token}` },
        });
        if (!response.ok) console.warn(`Session revocation failed (${response.status}); signed out locally anyway.`);
      }
    } catch (error) {
      console.warn("Session revocation failed (signed out locally anyway):", error);
    }
  }
  await strategy.signOut();
  // Anonymous-first installs drop back to a fresh guest session.
  if (ANONYMOUS_AUTH && backend.configured) await strategy.signInAnonymously();
});

onMessage("emailSignIn", ({ email, password }) => {
  assertConfigured();
  return backend.signInWithEmail(email, password);
});

onMessage("emailSignUp", ({ email, password }) => {
  assertConfigured();
  return backend.signUpWithEmail(email, password);
});

onMessage("emailPasswordReset", ({ email }) => {
  assertConfigured();
  return backend.sendPasswordReset(email);
});
