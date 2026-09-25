/**
 * The Node the kit needs. astro 7 (the site template) and firebase-admin 14
 * (the Firebase backend) require 22.12, and the root package.json and
 * .nvmrc pin it. The wizard checks first, so a buyer on an older Node hears
 * it before the install or a deploy fails halfway.
 */
import process from "node:process";

export const REQUIRED_NODE = "22.12.0";

/**
 * @param {string} [version] a Node version, process.versions.node by default
 * @returns {string | null} what to do about it, or null when it is enough
 */
export function nodeVersionProblem(version = process.versions.node) {
  const [major = 0, minor = 0] = version.split(".").map(Number);
  const [needMajor = 0, needMinor = 0] = REQUIRED_NODE.split(".").map(Number);
  if (major > needMajor || (major === needMajor && minor >= needMinor)) return null;
  return `ExtensionStart needs Node ${REQUIRED_NODE} or newer, and this is Node ${version}. Install it (\`nvm install\` reads the clone's .nvmrc), then rerun.`;
}
