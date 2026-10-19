/**
 * The kit's placeholder assets a store listing must not ship: the mug
 * icon, and the sample product's pictures on the website template. Each is
 * known by its file's SHA-256, so a buyer's own file under the same name
 * counts as replaced. prep-store-submission checks the icon by the same
 * hash (the wizard's test/placeholders.test.js keeps the three in step).
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const PLACEHOLDERS = [
  {
    path: "apps/extension/public/icon/128.png",
    sha256: "ce3103f76d745ab18f641a2347243be56d01ac585b94c2b5354516ec225f6c51",
    next: "Icon: replace the kit's placeholder PNGs in apps/extension/public/icon/ (16, 32, 48, 96 and 128 px)",
  },
  {
    path: "apps/site/public/screenshots/ask.webp",
    sha256: "02bf2c770db5353dfb947255dbbdcf2fcc247b2df054deb284f4a0c18fe06813",
    next: "Website: apps/site/src/site.ts and public/screenshots/ still show the sample product; write your own copy",
  },
];

/**
 * The placeholders still in the clone, as their "Next" lines.
 * @param {string} root repo root
 * @returns {string[]}
 */
export function placeholdersLeft(root) {
  return PLACEHOLDERS.filter(({ path, sha256 }) => {
    const file = join(root, path);
    return existsSync(file) && createHash("sha256").update(readFileSync(file)).digest("hex") === sha256;
  }).map((p) => p.next);
}
