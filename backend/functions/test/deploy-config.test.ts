/**
 * What `firebase deploy` uploads. firebase-tools packages the functions
 * source minus exactly firebase.json's `ignore` list (its own defaults,
 * `*.local` among them, apply only when the list is absent), matching each
 * pattern against the file's basename with dotfiles included.
 */
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const config = JSON.parse(readFileSync(new URL("../firebase.json", import.meta.url), "utf8")) as {
  functions: Array<{ ignore: string[] }>;
};
const ignore = config.functions[0]?.ignore ?? [];

/** Basename glob (`*` only), the subset of minimatch these patterns use. */
function ignored(name: string): boolean {
  return ignore.some((glob) =>
    new RegExp(
      `^${glob
        .split("*")
        .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
        .join(".*")}$`,
    ).test(name),
  );
}

it("the functions deploy never uploads local secrets (the emulator's .secret.local holds real keys)", () => {
  // Basename patterns only, so the matcher above is faithful.
  expect(ignore.every((glob) => !glob.includes("/") && !/[?[\]{}!]/.test(glob))).toBe(true);
  expect(ignored(".secret.local")).toBe(true);
  expect(ignored(".env.local")).toBe(true);
});
