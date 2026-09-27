/**
 * The project guard: backend scripts and deploys refuse to run against a
 * Firebase project that cannot be yours. `your-firebase-project-id`, the
 * checked-in placeholder, means `firebase use <your-project-id>` never ran.
 *
 * The provider scripts and the doctor import it and check the project
 * .firebaserc selects. Both deploys run it as their predeploy hook, where
 * it checks the project the deploy targets.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import process from "node:process";

export const PLACEHOLDER_PROJECT_ID = "your-firebase-project-id";

/** The project id `firebase use` wrote to ./.firebaserc, or null when there is none. */
export function resolveProjectId(firebasercPath = ".firebaserc") {
  try {
    const rc = JSON.parse(readFileSync(firebasercPath, "utf8"));
    return rc?.projects?.default ?? null;
  } catch {
    return null;
  }
}

/** Why the project id is unusable, or null when it is fine. The doctor reports it as a failed check. */
export function projectGuardError(projectId) {
  if (projectId == null) {
    return "No Firebase project selected: run `firebase use <your-project-id>` here first.";
  }
  if (projectId === PLACEHOLDER_PROJECT_ID) {
    return (
      `Firebase project is still the placeholder "${PLACEHOLDER_PROJECT_ID}".\n` +
      "Run `firebase use <your-project-id>` here first (create the project at\n" +
      "https://console.firebase.google.com if you haven't)."
    );
  }
  return null;
}

/**
 * The project a deploy targets, as its predeploy hook sees it. firebase-tools
 * hands hooks GCLOUD_PROJECT, which honors `--project`, so it wins over
 * .firebaserc.
 */
export function deployProjectId(env = process.env, firebasercPath = ".firebaserc") {
  return env["GCLOUD_PROJECT"] || resolveProjectId(firebasercPath);
}

/** Exits 1 with the reason unless the project is usable. */
export function assertBuyerProject(projectId = resolveProjectId()) {
  const error = projectGuardError(projectId);
  if (error) {
    console.error(`✗ ${error}`);
    process.exit(1);
  }
  return projectId;
}

// Run directly: the predeploy hooks.
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const projectId = assertBuyerProject(deployProjectId());
  console.log(`✓ Firebase project: ${projectId}`);
}
