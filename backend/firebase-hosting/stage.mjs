/**
 * Hosting predeploy (firebase.json): assembles what this project's Firebase
 * Hosting serves into .stage/. The website template's build (apps/site, when
 * the clone keeps it) takes the root; this directory's pages sit next to it:
 * the Google sign-in fallback at /auth, the checkout returns at /success,
 * /cancel and /portal, the uninstall survey at /uninstall.
 */
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * @param {{ here: string, root: string, build?: (root: string) => void }} paths
 * @returns {{ site: boolean }} whether the website template went in
 */
export function stage({ here, root, build = buildSite }) {
  const out = join(here, ".stage");
  const site = join(root, "apps", "site");
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out);
  const hasSite = existsSync(join(site, "package.json"));
  if (hasSite) {
    build(root);
    cpSync(join(site, "dist"), out, { recursive: true });
  }
  cpSync(join(here, "public"), out, { recursive: true });
  return { site: hasSite };
}

function buildSite(root) {
  execFileSync("pnpm", ["--filter", "@extensionstart/site", "build"], {
    cwd: root,
    stdio: "inherit",
    shell: process.platform === "win32",
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const here = dirname(fileURLToPath(import.meta.url));
  const { site } = stage({ here, root: join(here, "..", "..") });
  console.log(site ? "staged: the website and the hosted pages" : "staged: the hosted pages (no website template)");
}
