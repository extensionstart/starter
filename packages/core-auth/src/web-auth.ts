/**
 * chrome.identity.launchWebAuthFlow as a promise, with user-cancel detection
 * mapped to the kit's typed error. Shared by every stack's Google sign-in;
 * no SDK reaches another stack's bundle through this file.
 */
import { AuthError } from "./types";

export function launchWebAuthFlow(url: string): Promise<string> {
  return new Promise((resolve, reject) => {
    chrome.identity.launchWebAuthFlow({ url, interactive: true }, (redirectUrl) => {
      const lastError = chrome.runtime.lastError;
      if (lastError || !redirectUrl) {
        const message = lastError?.message ?? "Auth flow returned no redirect";
        const cancelled = /cancel|closed|did not approve/i.test(message);
        reject(new AuthError(cancelled ? "cancelled" : "unknown", message));
      } else {
        resolve(redirectUrl);
      }
    });
  });
}
