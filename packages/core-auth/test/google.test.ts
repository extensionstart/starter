/**
 * googleWebAuthFlow: the launchWebAuthFlow implicit flow. chrome.identity
 * and Firebase's GoogleAuthProvider are stubbed; the redirect fragment is
 * what Google would send back.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("firebase/auth/web-extension", () => ({
  GoogleAuthProvider: {
    credential: (idToken: string | null, accessToken: string | null) => ({ idToken, accessToken }),
  },
}));

const { googleWebAuthFlow } = await import("../src/google");

let redirect: (authorizeUrl: URL) => string | undefined;
let lastError: { message: string } | undefined;

beforeEach(() => {
  lastError = undefined;
  (globalThis as unknown as { chrome: unknown }).chrome = {
    runtime: {
      get lastError() {
        return lastError;
      },
    },
    identity: {
      getRedirectURL: () => "https://ext-id.chromiumapp.org/",
      launchWebAuthFlow: (details: { url: string }, callback: (url?: string) => void) => {
        callback(redirect(new URL(details.url)));
      },
    },
  };
});

const flow = () => googleWebAuthFlow({ clientId: "client-1.apps.googleusercontent.com" });

describe("googleWebAuthFlow", () => {
  it("returns Google's tokens as a credential when the state matches", async () => {
    redirect = (url) => {
      const state = url.searchParams.get("state");
      return `https://ext-id.chromiumapp.org/#state=${state}&id_token=id-1&access_token=at-1`;
    };
    await expect(flow().getCredential()).resolves.toEqual({ idToken: "id-1", accessToken: "at-1" });
  });

  it("asks for the account chooser and the implicit id-token response", async () => {
    let seen: URL | undefined;
    redirect = (url) => {
      seen = url;
      return `https://ext-id.chromiumapp.org/#state=${url.searchParams.get("state")}&id_token=x`;
    };
    await flow().getCredential();
    expect(seen?.searchParams.get("prompt")).toBe("select_account");
    expect(seen?.searchParams.get("response_type")).toBe("token id_token");
    expect(seen?.searchParams.get("redirect_uri")).toBe("https://ext-id.chromiumapp.org/");
  });

  it("rejects a redirect whose state does not match", async () => {
    redirect = () => "https://ext-id.chromiumapp.org/#state=forged&id_token=id-1";
    await expect(flow().getCredential()).rejects.toMatchObject({ code: "invalid-credential" });
  });

  it("a denied consent is a cancel", async () => {
    redirect = (url) => `https://ext-id.chromiumapp.org/#state=${url.searchParams.get("state")}&error=access_denied`;
    await expect(flow().getCredential()).rejects.toMatchObject({ code: "cancelled" });
  });

  it("a closed window is a cancel", async () => {
    redirect = () => {
      lastError = { message: "The user did not approve access." };
      return undefined;
    };
    await expect(flow().getCredential()).rejects.toMatchObject({ code: "cancelled" });
  });
});
