import { describe, expect, it } from "vitest";
import { isLinkConflict, mapFirebaseAuthError } from "../src/strategy";
import { AuthError } from "../src/types";

const firebaseError = (code: string) => Object.assign(new Error(`Firebase: (${code})`), { code });

describe("isLinkConflict", () => {
  it.each([
    "auth/credential-already-in-use",
    "auth/email-already-in-use",
    "auth/provider-already-linked",
    "auth/account-exists-with-different-credential",
  ])("%s is a link conflict (fall back to sign-in)", (code) => {
    expect(isLinkConflict(firebaseError(code))).toBe(true);
  });

  it.each(["auth/network-request-failed", "auth/too-many-requests", "auth/invalid-credential"])(
    "%s is NOT a conflict (must surface, never silently switch accounts)",
    (code) => {
      expect(isLinkConflict(firebaseError(code))).toBe(false);
    },
  );

  it("non-Firebase errors are not conflicts", () => {
    expect(isLinkConflict(new Error("boom"))).toBe(false);
    expect(isLinkConflict(new AuthError("cancelled", "closed"))).toBe(false);
    expect(isLinkConflict(null)).toBe(false);
  });
});

describe("mapFirebaseAuthError", () => {
  it.each([
    ["auth/too-many-requests", "rate-limited"],
    ["auth/invalid-credential", "invalid-credential"],
    ["auth/wrong-password", "invalid-credential"],
    ["auth/invalid-email", "invalid-credential"],
    ["auth/email-already-in-use", "email-in-use"],
    ["auth/weak-password", "weak-password"],
    ["auth/user-not-found", "user-not-found"],
    ["auth/requires-recent-login", "requires-recent-login"],
    ["auth/network-request-failed", "network"],
    ["auth/popup-closed-by-user", "cancelled"],
    ["auth/cancelled-popup-request", "cancelled"],
    ["auth/user-cancelled", "cancelled"],
    ["auth/some-future-code", "unknown"],
  ] as const)("maps %s to %s", (firebaseCode, kitCode) => {
    const mapped = mapFirebaseAuthError(firebaseError(firebaseCode));
    expect(mapped).toBeInstanceOf(AuthError);
    expect(mapped.code).toBe(kitCode);
    expect(mapped.message).not.toBe("");
  });

  it("an AuthError passes through; anything else is unknown with its own message", () => {
    const cancelled = new AuthError("cancelled", "closed");
    expect(mapFirebaseAuthError(cancelled)).toBe(cancelled);
    expect(mapFirebaseAuthError(new Error("boom"))).toMatchObject({ code: "unknown", message: "boom" });
  });
});
