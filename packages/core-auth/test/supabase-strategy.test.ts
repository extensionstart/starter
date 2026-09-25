/**
 * The AuthStrategy contract on the Supabase strategy — the same behaviors
 * auth-contract.test.ts asserts for the Firebase strategy, driven through a
 * fake supabase-js client (the strategy takes the client as an argument, so
 * no module mocking is needed) and a stubbed chrome.identity.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient, User } from "@supabase/supabase-js";
import { createSupabaseAuthStrategy, mapSupabaseAuthError, toAuthUserFromSupabase } from "../src/supabase/strategy";
import { confirmPasswordReset, signInWithEmail, signUpWithEmail } from "../src/supabase/email";

// Explicit `undefined` overrides model fields GoTrue leaves out.
const supaUser = (overrides: { [K in keyof User]?: User[K] | undefined } = {}): User =>
  ({
    id: "uid-1",
    email: "a@b.test",
    user_metadata: { full_name: "A", avatar_url: "https://img.test/a.png" },
    app_metadata: { providers: ["google"] },
    is_anonymous: false,
    email_confirmed_at: "2026-01-01T00:00:00Z",
    ...overrides,
  }) as User;

const session = (user: User, token = "jwt-1") => ({ user, access_token: token });

type AuthApi = Record<string, ReturnType<typeof vi.fn>>;

function makeClient(auth: AuthApi): SupabaseClient {
  return { auth } as unknown as SupabaseClient;
}

const ok = <T>(data: T) => ({ data, error: null });

function baseAuth(currentSession: ReturnType<typeof session> | null): AuthApi {
  return {
    getSession: vi.fn(async () => ok({ session: currentSession })),
    signInWithOAuth: vi.fn(async () => ok({ url: "https://project.supabase.co/authorize" })),
    linkIdentity: vi.fn(async () => ok({ url: "https://project.supabase.co/authorize?link" })),
    exchangeCodeForSession: vi.fn(async () => ok({ session: session(supaUser()) })),
    signInAnonymously: vi.fn(),
    signOut: vi.fn(async () => ({ error: null })),
    refreshSession: vi.fn(async () => ok({ session: session(supaUser(), "jwt-2") })),
    onAuthStateChange: vi.fn(),
    updateUser: vi.fn(),
    signUp: vi.fn(),
    signInWithPassword: vi.fn(),
    verifyOtp: vi.fn(),
  };
}

const codeRedirect = "https://ext.chromiumapp.org/?code=abc";
const conflictRedirect = "https://ext.chromiumapp.org/?error_code=identity_already_exists&error_description=exists";

/** What chrome.identity.launchWebAuthFlow redirects to for each authorize URL. */
let launch = vi.fn<(url: string) => string | undefined>(() => codeRedirect);
let lastError: { message: string } | undefined;

beforeEach(() => {
  launch = vi.fn<(url: string) => string | undefined>(() => codeRedirect);
  lastError = undefined;
  vi.stubGlobal("chrome", {
    runtime: {
      get lastError() {
        return lastError;
      },
    },
    identity: {
      getRedirectURL: () => "https://ext.chromiumapp.org/",
      launchWebAuthFlow: ({ url }: { url: string }, callback: (redirect?: string) => void) => callback(launch(url)),
    },
  });
});

describe("createSupabaseAuthStrategy", () => {
  it("signs in via the OAuth flow and maps the user", async () => {
    const auth = baseAuth(null);
    const strategy = createSupabaseAuthStrategy(makeClient(auth));

    const user = await strategy.signIn();

    expect(auth.getSession).toHaveBeenCalled();
    expect(auth.signInWithOAuth).toHaveBeenCalledWith({
      provider: "google",
      options: expect.objectContaining({ redirectTo: "https://ext.chromiumapp.org/", skipBrowserRedirect: true }),
    });
    expect(launch).toHaveBeenCalledWith("https://project.supabase.co/authorize");
    expect(auth.exchangeCodeForSession).toHaveBeenCalledWith("abc");
    expect(user).toMatchObject({
      uid: "uid-1",
      email: "a@b.test",
      displayName: "A",
      photoURL: "https://img.test/a.png",
      isAnonymous: false,
      emailVerified: true,
      providerIds: ["google"],
    });
  });

  it("links onto an anonymous session, preserving the uid", async () => {
    const anon = supaUser({ id: "uid-anon", email: undefined, is_anonymous: true });
    const auth = baseAuth(session(anon));
    auth["exchangeCodeForSession"] = vi.fn(async () => ok({ session: session(supaUser({ id: "uid-anon" })) }));
    const strategy = createSupabaseAuthStrategy(makeClient(auth));

    const user = await strategy.signIn();

    expect(auth.linkIdentity).toHaveBeenCalled();
    expect(auth.signInWithOAuth).not.toHaveBeenCalled();
    expect(user.uid).toBe("uid-anon");
  });

  it("falls back to signing into the existing account on a link conflict", async () => {
    const anon = supaUser({ id: "uid-anon", is_anonymous: true });
    const auth = baseAuth(session(anon));
    auth["exchangeCodeForSession"] = vi.fn(async () => ok({ session: session(supaUser({ id: "uid-existing" })) }));
    launch.mockReturnValueOnce(conflictRedirect);
    const strategy = createSupabaseAuthStrategy(makeClient(auth));

    const user = await strategy.signIn();

    expect(auth.linkIdentity).toHaveBeenCalledTimes(1);
    expect(auth.signInWithOAuth).toHaveBeenCalledTimes(1);
    expect(user.uid).toBe("uid-existing");
  });

  it("surfaces user cancellation as the typed cancelled error", async () => {
    const auth = baseAuth(null);
    lastError = { message: "The user did not approve access." };
    launch.mockReturnValueOnce(undefined);
    const strategy = createSupabaseAuthStrategy(makeClient(auth));

    await expect(strategy.signIn()).rejects.toMatchObject({
      name: "AuthError",
      code: "cancelled",
    });
  });

  it("getUser returns null signed out and the mapped user signed in", async () => {
    expect(await createSupabaseAuthStrategy(makeClient(baseAuth(null))).getUser()).toBeNull();

    const signedIn = baseAuth(session(supaUser()));
    expect(await createSupabaseAuthStrategy(makeClient(signedIn)).getUser()).toMatchObject({
      uid: "uid-1",
    });
  });

  it("getToken reads the session token and force-refreshes on demand", async () => {
    const auth = baseAuth(session(supaUser(), "jwt-current"));
    const strategy = createSupabaseAuthStrategy(makeClient(auth));

    expect(await strategy.getToken()).toBe("jwt-current");
    expect(auth.refreshSession).not.toHaveBeenCalled();

    expect(await strategy.getToken(true)).toBe("jwt-2");
    expect(auth.refreshSession).toHaveBeenCalledTimes(1);
  });

  it("signs out with local scope only (revoke-everywhere is the backend route)", async () => {
    const auth = baseAuth(session(supaUser()));
    await createSupabaseAuthStrategy(makeClient(auth)).signOut();
    expect(auth.signOut).toHaveBeenCalledWith({ scope: "local" });
  });

  it("maps auth state changes and unsubscribes cleanly", async () => {
    const unsubscribe = vi.fn();
    let capture: ((event: string, s: ReturnType<typeof session> | null) => void) | undefined;
    const auth = baseAuth(null);
    auth["onAuthStateChange"] = vi.fn((cb: typeof capture) => {
      capture = cb;
      return { data: { subscription: { unsubscribe } } };
    });
    const listener = vi.fn();
    const stop = createSupabaseAuthStrategy(makeClient(auth)).onAuthStateChanged(listener);

    capture?.("SIGNED_IN", session(supaUser()));
    capture?.("SIGNED_OUT", null);
    expect(listener).toHaveBeenNthCalledWith(1, expect.objectContaining({ uid: "uid-1" }));
    expect(listener).toHaveBeenNthCalledWith(2, null);

    stop();
    expect(unsubscribe).toHaveBeenCalled();
  });
});

describe("email flows", () => {
  it("maps invalid credentials to the typed error", async () => {
    const auth = baseAuth(null);
    auth["signInWithPassword"] = vi.fn(async () => ({
      data: { user: null, session: null },
      error: Object.assign(new Error("bad"), { code: "invalid_credentials" }),
    }));
    await expect(signInWithEmail(makeClient(auth), "a@b.test", "pw")).rejects.toMatchObject({
      code: "invalid-credential",
    });
  });

  it("upgrades an anonymous session in place via updateUser (uid preserved)", async () => {
    const anon = supaUser({ id: "uid-anon", is_anonymous: true });
    const auth = baseAuth(session(anon));
    auth["updateUser"] = vi.fn(async () => ok({ user: supaUser({ id: "uid-anon" }) }));

    const user = await signUpWithEmail(makeClient(auth), "a@b.test", "pw123456");

    expect(auth.updateUser).toHaveBeenCalledWith({ email: "a@b.test", password: "pw123456" });
    expect(auth.signUp).not.toHaveBeenCalled();
    expect(user.uid).toBe("uid-anon");
  });

  it("signs up fresh when there is no anonymous session", async () => {
    const auth = baseAuth(null);
    auth["signUp"] = vi.fn(async () => ok({ user: supaUser({ id: "uid-new" }), session: null }));

    const user = await signUpWithEmail(makeClient(auth), "a@b.test", "pw123456");

    expect(user.uid).toBe("uid-new");
    expect(auth.updateUser).not.toHaveBeenCalled();
  });

  it("maps duplicate-email sign-up to email-in-use", async () => {
    const auth = baseAuth(null);
    auth["signUp"] = vi.fn(async () => ({
      data: { user: null, session: null },
      error: Object.assign(new Error("exists"), { code: "user_already_exists" }),
    }));
    await expect(signUpWithEmail(makeClient(auth), "a@b.test", "pw123456")).rejects.toMatchObject({
      code: "email-in-use",
    });
  });
});

describe("password reset by code", () => {
  const failure = (code: string) => ({
    data: { user: null, session: null },
    error: Object.assign(new Error(code), { code }),
  });

  it("checks the code as a recovery code, then saves the new password on that session", async () => {
    const auth = baseAuth(null);
    auth["verifyOtp"] = vi.fn(async () => ok({ user: supaUser(), session: session(supaUser()) }));
    auth["updateUser"] = vi.fn(async () => ok({ user: supaUser() }));

    const user = await confirmPasswordReset(makeClient(auth), "a@b.test", " 482913 ", "new-pass-1");

    expect(auth.verifyOtp).toHaveBeenCalledWith({ email: "a@b.test", token: "482913", type: "recovery" });
    expect(auth.updateUser).toHaveBeenCalledWith({ password: "new-pass-1" });
    expect(user.uid).toBe("uid-1");
  });

  it("a wrong or expired code is invalid-code, and no password is saved", async () => {
    const auth = baseAuth(null);
    auth["verifyOtp"] = vi.fn(async () => failure("otp_expired"));
    await expect(confirmPasswordReset(makeClient(auth), "a@b.test", "000000", "new-pass-1")).rejects.toMatchObject({
      code: "invalid-code",
    });
    expect(auth.updateUser).not.toHaveBeenCalled();
  });

  it("a weak or reused password is weak-password", async () => {
    for (const code of ["weak_password", "same_password"]) {
      const auth = baseAuth(null);
      auth["verifyOtp"] = vi.fn(async () => ok({ user: supaUser(), session: session(supaUser()) }));
      auth["updateUser"] = vi.fn(async () => failure(code));
      await expect(confirmPasswordReset(makeClient(auth), "a@b.test", "482913", "x")).rejects.toMatchObject({
        code: "weak-password",
      });
    }
  });
});

describe("mapping helpers", () => {
  it("maps rate limits, unknown codes, and network failures", () => {
    expect(mapSupabaseAuthError(Object.assign(new Error("x"), { code: "over_request_rate_limit" })).code).toBe(
      "rate-limited",
    );
    expect(mapSupabaseAuthError(new TypeError("Failed to fetch")).code).toBe("network");
    expect(mapSupabaseAuthError(new Error("weird")).code).toBe("unknown");
  });

  it("maps a minimal user shape with safe fallbacks", () => {
    // Live-QA regression (2026-08-25): GoTrue anonymous users carry
    // email: "" (not undefined) — it must normalize to null, never reach
    // Stripe's customer_email.
    expect(toAuthUserFromSupabase(supaUser({ email: "", is_anonymous: true })).email).toBeNull();

    const user = toAuthUserFromSupabase(
      supaUser({
        email: undefined,
        user_metadata: {},
        app_metadata: {},
        is_anonymous: undefined,
        email_confirmed_at: undefined,
      }),
    );
    expect(user).toEqual({
      uid: "uid-1",
      email: null,
      displayName: null,
      photoURL: null,
      isAnonymous: false,
      emailVerified: false,
      providerIds: [],
    });
  });
});
