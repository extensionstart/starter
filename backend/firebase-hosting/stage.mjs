/**
 * The Hosting predeploy (firebase.json): assembles what Hosting serves into
 * .stage/. The website template's build (apps/site, when the clone has it)
 * takes the root, and public/ goes next to it: the sign-in fallback at
 * /auth, the checkout returns at /success, /cancel and /portal, and the
 * uninstall survey at /uninstall. The extension's icon goes to /icon.png,
 * where those pages show it next to the product's name.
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
  const icon = join(root, "apps", "extension", "public", "icon", "128.png");
  if (existsSync(icon)) cpSync(icon, join(out, "icon.png"));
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
