/**
 * Project guard — refuses to run backend scripts/deploys against a Firebase
 * project that cannot be the buyer's: `your-firebase-project-id`, the
 * checked-in placeholder, is the project of a clone that never ran
 * `firebase use <their-project-id>`.
 *
 * Used two ways:
 *   - imported (`resolveProjectId` / `assertBuyerProject`) by the provider
 *     scripts and the doctor, which act on the project .firebaserc selects
 *   - run standalone as the predeploy hook of both deploys, functions
 *     (`node scripts/check-project.mjs`) and hosting
 *     (`node ../functions/scripts/check-project.mjs`), where it guards the
 *     project the deploy targets
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import process from "node:process";

export const PLACEHOLDER_PROJECT_ID = "your-firebase-project-id";

/**
 * Read the active project id from ./.firebaserc (what `firebase use` wrote).
 * Returns null when the file is missing/unreadable.
 */
export function resolveProjectId(firebasercPath = ".firebaserc") {
  try {
    const rc = JSON.parse(readFileSync(firebasercPath, "utf8"));
    return rc?.projects?.default ?? null;
  } catch {
    return null;
  }
}

/**
 * Returns an error message when the project id is unusable for a buyer,
 * or null when it is fine. Pure — the doctor uses this to report a failing
 * check instead of crashing.
 */
export function projectGuardError(projectId) {
  if (projectId == null) {
    return "No Firebase project selected — run `firebase use <your-project-id>` here first.";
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
 * The project a deploy targets, as its predeploy hook sees it: firebase-tools
 * hands hooks GCLOUD_PROJECT, which honors `--project`, so it wins over
 * .firebaserc.
 */
export function deployProjectId(env = process.env, firebasercPath = ".firebaserc") {
  return env["GCLOUD_PROJECT"] || resolveProjectId(firebasercPath);
}

/** Exit(1) with a clear message unless the project is usable. */
export function assertBuyerProject(projectId = resolveProjectId()) {
  const error = projectGuardError(projectId);
  if (error) {
    console.error(`✗ ${error}`);
    process.exit(1);
  }
  return projectId;
}

// Standalone mode (the predeploy hooks).
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const projectId = assertBuyerProject(deployProjectId());
  console.log(`✓ Firebase project: ${projectId}`);
}
