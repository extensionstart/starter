/**
 * The oldest Node the kit runs on, the same as "engines" in the root
 * package.json: ESLint 10 requires 22.13. (.nvmrc names the one to install.)
 * The wizard checks first, so anyone on an older Node hears it before an
 * install or a deploy fails halfway.
 */
import process from "node:process";

export const REQUIRED_NODE = "22.13.0";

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
