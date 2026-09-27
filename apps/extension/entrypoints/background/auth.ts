/**
 * Auth, the same on every backend stack: the sign-in messages, the
 * anonymous-first guest, and the single writer of storage.local.user and
 * storage.local.backendConfigured. The stack folder (`#backend`) supplies
 * the AuthStrategy and the email flows. Tokens never leave the background.
 */
import { backend } from "#backend";
import { onMessage } from "@/utils/messaging";
import { API_URL } from "@/utils/urls";

const { strategy } = backend;

// Until the backend config is filled in, tell the UI and log the setup hint
// once. Everything that would touch the network checks `backend.configured`.
void browser.storage.local.set({ backendConfigured: backend.configured });
if (!backend.configured) {
  console.info(
    `[ExtensionStart] ${backend.setupHint} Sign-in, billing, and broadcasts are disabled until then; everything else works.`,
  );
}

function assertConfigured(): void {
  if (!backend.configured) throw new Error(backend.setupHint);
}

// The UI's user snapshot. Registered at the top level, it fires once the SDK
// restores its session on every worker start, so the stored `user` never
// goes stale across restarts.
strategy.onAuthStateChanged((user) => {
  if (user) void browser.storage.local.set({ user });
  else void browser.storage.local.remove("user");
});

// Anonymous-first: with WXT_ANONYMOUS_AUTH=true every install gets a guest
// uid right away. Signing in later links the account in place, so the uid
// and everything keyed on it survive. It waits for the stored session, so an
// existing one is kept.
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

onMessage("signIn", () => {
  assertConfigured();
  return strategy.signIn();
});

/**
 * Log out everywhere: POST /auth/revoke ends every session of the account,
 * so other devices lose access when their tokens expire. Best effort: a
 * failure is logged and the local sign-out still happens.
 */
async function revokeAllSessions(): Promise<void> {
  if (!API_URL) {
    console.warn("WXT_API_URL is not set, so sign-out ends this session only: other devices stay signed in.");
    return;
  }
  try {
    const token = await strategy.getToken();
    if (!token) return;
    const response = await fetch(`${API_URL}/auth/revoke`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!response.ok) console.warn(`Session revocation failed (${response.status}); signed out locally anyway.`);
  } catch (error) {
    console.warn("Session revocation failed (signed out locally anyway):", error);
  }
}

onMessage("signOut", async () => {
  const user = await strategy.getUser();
  // A guest has nothing to revoke.
  if (user && !user.isAnonymous) await revokeAllSessions();
  await strategy.signOut();
  // An anonymous-first install drops back to a fresh guest.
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
