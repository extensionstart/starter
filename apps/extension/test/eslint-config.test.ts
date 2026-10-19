/**
 * Guard for the lint-level security bans. A flat-config block that sets a
 * rule replaces the rule's whole option list, so an override (like the
 * getIdToken ban in eslint.config.js) can switch the DOM-sink bans off for
 * every file it matches without a single lint error. This checks the
 * resolved config of one file per surface.
 */
import { fileURLToPath } from "node:url";
import { ESLint } from "eslint";
import { describe, expect, it } from "vitest";

const eslint = new ESLint({ cwd: fileURLToPath(new URL("..", import.meta.url)) });

async function options(file: string, rule: string): Promise<Array<Record<string, string>>> {
  const config = (await eslint.calculateConfigForFile(file)) as { rules: Record<string, unknown[]> };
  return (config.rules[rule] ?? []).slice(1) as Array<Record<string, string>>;
}

/**
 * One file per surface. The rules match by path, so a file need not exist:
 * `example.content` stands for any content script, whether or not the clone
 * still has the kit's on-page demo.
 */
const CONTENT_SCRIPT = "entrypoints/example.content/index.tsx";
const SURFACES = [
  CONTENT_SCRIPT,
  "entrypoints/popup/main.tsx",
  "components/AppProviders.tsx",
  "entrypoints/background/index.ts",
];

describe("lint config", () => {
  it("bans the DOM sinks on every surface", async () => {
    for (const file of SURFACES) {
      const banned = (await options(file, "no-restricted-properties")).map((o) => o["property"]);
      expect(banned, file).toEqual(expect.arrayContaining(["innerHTML", "outerHTML", "insertAdjacentHTML"]));
      const selectors = (await options(file, "no-restricted-syntax")).map((o) => o["selector"]);
      expect(
        selectors.some((s) => s?.includes("dangerouslySetInnerHTML")),
        file,
      ).toBe(true);
    }
  });

  it("keeps tokens and the SDK clients in the background, on either stack", async () => {
    const ui = await options("components/AppProviders.tsx", "no-restricted-properties");
    expect(ui.some((o) => o["property"] === "getIdToken")).toBe(true);
    const background = await options("entrypoints/background/index.ts", "no-restricted-properties");
    expect(background.some((o) => o["property"] === "getIdToken")).toBe(false);

    const imports = async (file: string) =>
      (
        (await options(file, "no-restricted-imports"))[0] as unknown as { patterns: Array<{ group: string[] }> }
      ).patterns.flatMap((p) => p.group);
    for (const file of ["components/AppProviders.tsx", CONTENT_SCRIPT]) {
      expect(await imports(file)).toEqual(expect.arrayContaining(["@/utils/firebase"])); // module:backend-firebase
      expect(await imports(file)).toEqual(expect.arrayContaining(["@/utils/supabase"])); // module:backend-supabase
      // The package-boundary rule survives the override.
      expect(await imports(file)).toEqual(expect.arrayContaining(["@extensionstart/*/src/*"]));
    }
    expect(await imports("entrypoints/background/auth.ts")).not.toContain("@/utils/firebase"); // module:backend-firebase
    expect(await imports("entrypoints/background/auth.ts")).not.toContain("@/utils/supabase"); // module:backend-supabase
  });
});
