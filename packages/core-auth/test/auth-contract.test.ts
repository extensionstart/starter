/**
 * The AuthStrategy contract on Firebase, whatever the interactive provider
 * (web-auth-flow or the offscreen popup). The Firebase SDK is mocked at the
 * module boundary, and the provider is a fake InteractiveCredentialProvider.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

interface FakeUser {
  uid: string;
  email: string | null;
  displayName: string | null;
  photoURL: string | null;
  isAnonymous: boolean;
  emailVerified: boolean;
  providerData: Array<{ providerId: string }>;
}

const fakeUser = (overrides: Partial<FakeUser> = {}): FakeUser => ({
  uid: "uid-1",
  email: "a@b.test",
  displayName: "A",
  photoURL: null,
  isAnonymous: false,
  emailVerified: true,
  providerData: [{ providerId: "google.com" }],
  ...overrides,
});

const sdk = vi.hoisted(() => ({
  signInWithCredential: vi.fn(),
  linkWithCredential: vi.fn(),
  signInAnonymously: vi.fn(),
  signOut: vi.fn(),
  onIdTokenChanged: vi.fn(),
}));

vi.mock("firebase/auth/web-extension", () => ({
  signInWithCredential: sdk.signInWithCredential,
  linkWithCredential: sdk.linkWithCredential,
  signInAnonymously: sdk.signInAnonymously,
  signOut: sdk.signOut,
  onIdTokenChanged: sdk.onIdTokenChanged,
}));

const { createAuthStrategy, isLinkConflict } = await import("../src/strategy");

const CREDENTIAL = { providerId: "google.com", signInMethod: "google.com" };

function makeAuth(currentUser: FakeUser | null) {
  let readyCalls = 0;
  const auth = {
    currentUser,
    authStateReady: vi.fn(async () => {
      readyCalls++;
    }),
  };
  return {
    auth: auth as never,
    readyCalls: () => readyCalls,
    setUser: (u: FakeUser | null) => {
      auth.currentUser = u as never;
    },
  };
}

function makeStrategy(currentUser: FakeUser | null) {
  const { auth, readyCalls } = makeAuth(currentUser);
  const getCredential = vi.fn(async () => CREDENTIAL as never);
  const strategy = createAuthStrategy(auth, { interactive: { getCredential } });
  return { strategy, getCredential, readyCalls };
}

const firebaseError = (code: string) => Object.assign(new Error(`Firebase: (${code})`), { code });

beforeEach(() => {
  vi.clearAllMocks();
});

describe("AuthStrategy contract", () => {
  it("signIn: signed-out → signInWithCredential with the provider's credential", async () => {
    sdk.signInWithCredential.mockResolvedValue({ user: fakeUser() });
    const { strategy, getCredential } = makeStrategy(null);

    const user = await strategy.signIn();

    expect(getCredential).toHaveBeenCalledOnce();
    expect(sdk.signInWithCredential).toHaveBeenCalledWith(expect.anything(), CREDENTIAL);
    expect(sdk.linkWithCredential).not.toHaveBeenCalled();
    expect(user).toMatchObject({ uid: "uid-1", email: "a@b.test", providerIds: ["google.com"] });
  });

  it("signIn: anonymous session → links in place, uid preserved", async () => {
    const anon = fakeUser({ uid: "anon-uid", isAnonymous: true, email: null, providerData: [] });
    sdk.linkWithCredential.mockResolvedValue({
      user: fakeUser({ uid: "anon-uid", isAnonymous: false }),
    });
    const { strategy } = makeStrategy(anon);

    const user = await strategy.signIn();

    expect(sdk.linkWithCredential).toHaveBeenCalledWith(anon, CREDENTIAL);
    expect(sdk.signInWithCredential).not.toHaveBeenCalled();
    expect(user.uid).toBe("anon-uid");
  });

  it("signIn: link conflict → signs into the existing account instead", async () => {
    const anon = fakeUser({ uid: "anon-uid", isAnonymous: true });
    sdk.linkWithCredential.mockRejectedValue(firebaseError("auth/credential-already-in-use"));
    sdk.signInWithCredential.mockResolvedValue({ user: fakeUser({ uid: "existing-uid" }) });
    const { strategy } = makeStrategy(anon);

    const user = await strategy.signIn();

    expect(user.uid).toBe("existing-uid");
    expect(sdk.signInWithCredential).toHaveBeenCalledWith(expect.anything(), CREDENTIAL);
  });

  it("signIn: non-conflict link failure surfaces as a typed error, never a silent account switch", async () => {
    const anon = fakeUser({ isAnonymous: true });
    sdk.linkWithCredential.mockRejectedValue(firebaseError("auth/network-request-failed"));
    const { strategy } = makeStrategy(anon);

    await expect(strategy.signIn()).rejects.toMatchObject({
      name: "AuthError",
      code: "network",
    });
    expect(sdk.signInWithCredential).not.toHaveBeenCalled();

    // Only the codes that mean "this credential already has an account" switch to it.
    for (const code of [
      "auth/credential-already-in-use",
      "auth/email-already-in-use",
      "auth/provider-already-linked",
      "auth/account-exists-with-different-credential",
    ]) {
      expect(isLinkConflict(firebaseError(code)), code).toBe(true);
    }
    for (const code of ["auth/network-request-failed", "auth/too-many-requests", "auth/invalid-credential"]) {
      expect(isLinkConflict(firebaseError(code)), code).toBe(false);
    }
    expect(isLinkConflict(new Error("boom"))).toBe(false);
  });

  it("every read gates on authStateReady (phantom signed-out guard)", async () => {
    const { strategy, readyCalls } = makeStrategy(null);
    await strategy.getUser();
    await strategy.getToken();
    await strategy.ready();
    expect(readyCalls()).toBe(3);
  });

  it("onAuthStateChanged follows the id token: maps users, null passes through", () => {
    // onIdTokenChanged, because Firebase's onAuthStateChanged skips a
    // same-uid change: a guest linked to Google would stay anonymous.
    const seen: unknown[] = [];
    let captured: ((u: FakeUser | null) => void) | undefined;
    sdk.onIdTokenChanged.mockImplementation((_auth, listener) => {
      captured = listener as (u: FakeUser | null) => void;
      return () => {};
    });
    const { strategy } = makeStrategy(null);
    strategy.onAuthStateChanged((u) => seen.push(u));

    captured?.(fakeUser());
    captured?.(null);

    expect(seen[0]).toMatchObject({ uid: "uid-1", providerIds: ["google.com"] });
    expect(seen[1]).toBeNull();
  });
});
