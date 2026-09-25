/**
 * backend/firebase-hosting/stage.mjs (the Hosting predeploy): the website
 * template's build at the root, the hosted pages next to it. Skipped in a
 * clone without the Firebase backend.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const STAGE = join(dirname(fileURLToPath(import.meta.url)), "../../../backend/firebase-hosting/stage.mjs");

test(
  "stage: the website at the root, the hosted pages next to it; without the website only the pages",
  { skip: !existsSync(STAGE) },
  async () => {
    const { stage } = await import(pathToFileURL(STAGE).href);
    const root = mkdtempSync(join(tmpdir(), "extstart-stage-"));
    try {
      const here = join(root, "backend/firebase-hosting");
      mkdirSync(join(here, "public"), { recursive: true });
      for (const page of ["auth.html", "success.html", "signInWithPopup.js"])
        writeFileSync(join(here, "public", page), page);
      mkdirSync(join(root, "apps/site/dist/help"), { recursive: true });
      writeFileSync(join(root, "apps/site/package.json"), "{}");
      writeFileSync(join(root, "apps/site/dist/index.html"), "landing");
      writeFileSync(join(root, "apps/site/dist/help/index.html"), "help");
      const built = [];
      assert.deepEqual(stage({ here, root, build: (r) => built.push(r) }), { site: true });
      assert.deepEqual(built, [root], "the site is built first");
      const out = join(here, ".stage");
      assert.deepEqual(readdirSync(out).sort(), [
        "auth.html",
        "help",
        "index.html",
        "signInWithPopup.js",
        "success.html",
      ]);
      assert.equal(readFileSync(join(out, "index.html"), "utf8"), "landing", "the website owns the root");

      rmSync(join(root, "apps/site"), { recursive: true, force: true });
      assert.deepEqual(stage({ here, root, build: () => assert.fail("no site to build") }), { site: false });
      assert.deepEqual(
        readdirSync(out).sort(),
        ["auth.html", "signInWithPopup.js", "success.html"],
        "a fresh stage each time",
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);
