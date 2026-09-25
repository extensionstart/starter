/**
 * backend/firebase-hosting/firebase.json: the hosted sign-in page the
 * offscreen fallback frames (/auth) may be framed by an extension only, and
 * nothing else Hosting serves gets that header (the website at the root,
 * Firebase Auth's own /__/auth/ frames under the page, checkout landing on
 * /success). No rewrite serves the page at another path: headers match the
 * requested path, so a rewritten copy would carry no frame-ancestors.
 */
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const CONFIG = new URL("../../firebase-hosting/firebase.json", import.meta.url);

describe("hosting headers", () => {
  it("only an extension may frame the sign-in page", (ctx) => {
    if (!existsSync(CONFIG)) {
      ctx.skip();
      return;
    }
    const { hosting } = JSON.parse(readFileSync(CONFIG, "utf8")) as {
      hosting: {
        headers: Array<{ regex: string; headers: Array<{ key: string; value: string }> }>;
        rewrites?: Array<{ source?: string; regex?: string; destination: string }>;
      };
    };
    const rules = hosting.headers.filter((rule) =>
      rule.headers.some((h) => h.key === "Content-Security-Policy" && h.value === "frame-ancestors chrome-extension:"),
    );
    expect(rules).toHaveLength(1);
    const framed = (path: string) => new RegExp(rules[0]?.regex ?? "$^").test(path);
    expect(framed("/auth")).toBe(true);
    expect(framed("/auth.html")).toBe(true);
    for (const path of [
      "/",
      "/index.html",
      "/help/",
      "/__/auth/handler",
      "/__/auth/iframe",
      "/success",
      "/uninstall",
      "/signInWithPopup.js",
    ]) {
      expect(framed(path), path).toBe(false);
    }
    expect(
      (hosting.rewrites ?? []).filter((rule) => /auth/.test(rule.destination)),
      "no rewrite serves the sign-in page at another path",
    ).toEqual([]);
  });
});
