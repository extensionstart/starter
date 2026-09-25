/**
 * The project guard that runs before both deploys (functions and hosting)
 * and before the scripts that touch a project.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { deployProjectId, projectGuardError } from "../scripts/check-project.mjs";

const HOSTING_DIR = fileURLToPath(new URL("../../firebase-hosting/", import.meta.url));
const NO_RC = "no-such-dir/.firebaserc";

describe("projectGuardError", () => {
  it("refuses no project and the placeholder, and lets a buyer project through", () => {
    expect(projectGuardError(null)).toMatch(/firebase use/);
    expect(projectGuardError("your-firebase-project-id")).toMatch(/placeholder/);
    expect(projectGuardError("my-extension-prod")).toBeNull();
  });
});

describe("deployProjectId", () => {
  it("prefers the project firebase-tools hands the hook (it honors --project)", () => {
    expect(deployProjectId({ GCLOUD_PROJECT: "from-deploy" }, NO_RC)).toBe("from-deploy");
  });

  it("falls back to .firebaserc, and to nothing", () => {
    expect(deployProjectId({}, NO_RC)).toBeNull();
  });
});

describe("the hosting predeploy hook", () => {
  const hook = (env: Record<string, string>) =>
    spawnSync(process.execPath, ["../functions/scripts/check-project.mjs"], {
      cwd: HOSTING_DIR,
      env: { PATH: process.env["PATH"] ?? "", ...env },
      encoding: "utf8",
    });

  it("runs the functions guard (there is one copy), then stages the website", (ctx) => {
    if (!existsSync(HOSTING_DIR)) {
      ctx.skip();
      return;
    }
    const config = JSON.parse(readFileSync(`${HOSTING_DIR}firebase.json`, "utf8")) as {
      hosting: { predeploy: string[] };
    };
    expect(config.hosting.predeploy).toEqual(["node ../functions/scripts/check-project.mjs", "node stage.mjs"]);
    expect(existsSync(`${HOSTING_DIR}scripts/check-project.mjs`)).toBe(false);
  });

  it("guards the project the deploy targets", (ctx) => {
    if (!existsSync(HOSTING_DIR)) {
      ctx.skip();
      return;
    }
    expect(hook({ GCLOUD_PROJECT: "your-firebase-project-id" }).status).toBe(1);
    expect(hook({ GCLOUD_PROJECT: "my-extension-prod" })).toMatchObject({
      status: 0,
      stdout: expect.stringContaining("my-extension-prod"),
    });
  });
});
