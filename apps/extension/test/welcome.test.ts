import { afterEach, describe, expect, it, vi } from "vitest";
import { welcomeExcludePattern, welcomeUrl } from "@/utils/welcome";

describe("welcomeUrl", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("opens no page while urls.welcome is empty", () => {
    expect(welcomeUrl("")).toBeNull();
  });

  it("adds the version (dev in a dev build) and the browser, keeping the page's own query", () => {
    vi.stubEnv("BROWSER", "firefox");
    expect(welcomeUrl("https://acme.test/welcome/")).toBe("https://acme.test/welcome/?v=dev&b=firefox");
    expect(welcomeUrl("https://acme.test/welcome/?ref=store")).toBe(
      "https://acme.test/welcome/?ref=store&v=dev&b=firefox",
    );
  });
});

describe("welcomeExcludePattern", () => {
  it("keeps the content script off the welcome page the extension opens itself", () => {
    expect(welcomeExcludePattern("https://acme.test/welcome/")).toBe("https://acme.test/welcome*");
    expect(welcomeExcludePattern("")).toBeNull();
  });
});
