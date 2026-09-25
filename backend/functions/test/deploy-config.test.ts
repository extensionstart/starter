/**
 * What `firebase deploy` uploads. firebase-tools packages the functions
 * source minus exactly firebase.json's `ignore` list (its own defaults,
 * `*.local` among them, apply only when the list is absent), matching each
 * pattern against the file's basename with dotfiles included.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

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

describe("functions deploy upload", () => {
  it("uses basename patterns only, so the matcher above is faithful", () => {
    expect(ignore.every((glob) => !glob.includes("/") && !/[?[\]{}!]/.test(glob))).toBe(true);
  });

  it("never uploads local secrets (the emulator's .secret.local holds real keys)", () => {
    expect(ignored(".secret.local")).toBe(true);
    expect(ignored(".env.local")).toBe(true);
  });

  it("leaves out the dev-only folders", () => {
    for (const name of ["node_modules", "test", "test-rules", "test-integration", "coverage", "scripts", ".turbo"]) {
      expect(ignored(name), name).toBe(true);
    }
  });

  it("ships an npm lockfile in step with package.json (Cloud Build runs npm ci)", () => {
    const read = (file: string) =>
      JSON.parse(readFileSync(new URL(`../${file}`, import.meta.url), "utf8")) as {
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
        packages?: Record<string, { dependencies?: Record<string, string>; devDependencies?: Record<string, string> }>;
      };
    const pkg = read("package.json");
    const root = read("package-lock.json").packages?.[""];
    expect(root?.dependencies).toEqual(pkg.dependencies);
    expect(root?.devDependencies).toEqual(pkg.devDependencies);
  });

  it("keeps everything the deployed function and Cloud Build need", () => {
    for (const name of ["lib", "index.js", "package.json", "package-lock.json", ".npmrc", ".env"]) {
      expect(ignored(name), name).toBe(false);
    }
  });
});
