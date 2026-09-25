/**
 * Shared-session strategy contract — driven through injected fetch, tab
 * opener, and cookie watcher (no chrome globals in tests).
 */
import { describe, expect, it, vi } from "vitest";
import { createSharedSessionStrategy, toAuthUserFromSharedSession } from "../src/shared-session";

const SITE_USER = {
  id: "u-1",
  email: "a@b.test",
  name: "A",
  image: "https://img.test/a.png",
  emailVerified: true,
};

type FetchResponse = { ok: boolean; status: number; json: () => Promise<unknown> };
const jsonResponse = (body: unknown, status = 200): FetchResponse => ({
  ok: status < 400,
  status,
  json: async () => body,
});

function makeStrategy(overrides: { session?: () => unknown; onCookieChange?: (fire: () => void) => void }) {
  let fireCookieChange: () => void = () => {};
  const fetchFn = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
    if (String(url).endsWith("/get-session")) {
      return jsonResponse(overrides.session?.() ?? null) as unknown as Response;
    }
    if (String(url).endsWith("/sign-out")) {
      expect(init?.credentials).toBe("include");
      return jsonResponse({ success: true }) as unknown as Response;
    }
    throw new Error(`unexpected fetch ${String(url)}`);
  });
  const openSignInPage = vi.fn(async () => {});
  const strategy = createSharedSessionStrategy({
    apiUrl: "https://app.example.test/api/auth",
    signInUrl: "https://app.example.test/sign-in",
    signInTimeoutMs: 200,
    fetchFn: fetchFn as unknown as typeof fetch,
    openSignInPage,
    watchCookie: (_name, onChange) => {
      fireCookieChange = onChange;
      overrides.onCookieChange?.(onChange);
    },
  });
  return { strategy, fetchFn, openSignInPage, fireCookieChange: () => fireCookieChange() };
}

describe("createSharedSessionStrategy", () => {
  it("maps the website session to AuthUser and caches reads", async () => {
    const { strategy, fetchFn } = makeStrategy({ session: () => ({ user: SITE_USER }) });
    expect(await strategy.getUser()).toMatchObject({
      uid: "u-1",
      email: "a@b.test",
      displayName: "A",
      photoURL: "https://img.test/a.png",
      isAnonymous: false,
      emailVerified: true,
    });
    await strategy.getUser();
    // ready() fetched once; getUser serves the watched state.
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it("signIn opens the website and resolves when the cookie lands", async () => {
    let signedIn = false;
    const { strategy, openSignInPage, fireCookieChange } = makeStrategy({
      session: () => (signedIn ? { user: SITE_USER } : null),
    });

    const pending = strategy.signIn();
    await vi.waitFor(() => expect(openSignInPage).toHaveBeenCalledWith("https://app.example.test/sign-in"));

    signedIn = true;
    fireCookieChange();
    expect((await pending).uid).toBe("u-1");
  });

  it("signIn times out with the typed cancelled error", async () => {
    const { strategy } = makeStrategy({ session: () => null });
    await expect(strategy.signIn()).rejects.toMatchObject({ code: "cancelled" });
  });

  it("cookie changes push state to listeners; sign-out emits null once", async () => {
    let signedIn = true;
    const { strategy, fireCookieChange } = makeStrategy({
      session: () => (signedIn ? { user: SITE_USER } : null),
    });
    const seen: Array<string | null> = [];
    strategy.onAuthStateChanged((user) => seen.push(user?.uid ?? null));

    await strategy.ready();
    signedIn = false;
    fireCookieChange();
    await vi.waitFor(() => expect(seen).toContain(null));

    await strategy.signOut();
    expect(seen.filter((s) => s === null)).toHaveLength(1); // deduped
  });

  it("keeps the last known state when a refresh fails (offline grace)", async () => {
    let fail = false;
    const { strategy, fireCookieChange } = makeStrategy({
      session: () => {
        if (fail) throw new Error("offline");
        return { user: SITE_USER };
      },
    });
    await strategy.ready();
    fail = true;
    fireCookieChange();
    expect((await strategy.getUser())?.uid).toBe("u-1");
  });

  it("standalone-only surfaces refuse clearly; the cookie is the credential", async () => {
    const { strategy } = makeStrategy({ session: () => ({ user: SITE_USER }) });
    await expect(strategy.signInAnonymously()).rejects.toMatchObject({ name: "AuthError" });
    expect(await strategy.getToken()).toBeNull();
  });

  it("normalizes empty strings in the site user shape", () => {
    const user = toAuthUserFromSharedSession({ id: "u-2", email: "", name: "", image: "" });
    expect(user).toMatchObject({ uid: "u-2", email: null, displayName: null, photoURL: null });
  });
});
