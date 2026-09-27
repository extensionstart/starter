// The offscreen document for the Google sign-in fallback
// (background/firebase/offscreen-signin.ts): it frames the signInWithPopup
// page on your Firebase Hosting and relays its answer to the background.
import { onMessage, type OffscreenAuthResult } from "@/utils/messaging";
// The background checks it is set before it creates this document.
import { FIREBASE_HOSTING_URL as HOSTING_URL } from "@/utils/urls";

const HOSTING_ORIGIN = new URL(HOSTING_URL).origin;

// The page lives at /auth: the Hosting root is the website (apps/site).
const iframe = document.createElement("iframe");
iframe.src = new URL("/auth", HOSTING_URL).href;
document.body.appendChild(iframe);

onMessage(
  "offscreenGetAuth",
  () =>
    new Promise<OffscreenAuthResult>((resolve) => {
      function handleIframeMessage(event: MessageEvent) {
        // The hosted page answers with a JSON string; Firebase's own "!_"
        // pings and messages from any other origin are not the answer.
        if (event.origin !== HOSTING_ORIGIN) return;
        if (typeof event.data !== "string" || event.data.startsWith("!_")) return;
        try {
          const result = JSON.parse(event.data) as OffscreenAuthResult;
          window.removeEventListener("message", handleIframeMessage);
          resolve(result);
        } catch (e) {
          console.error("Error parsing iframe message:", e);
        }
      }

      window.addEventListener("message", handleIframeMessage);
      iframe.contentWindow?.postMessage({ initAuth: true }, HOSTING_ORIGIN);
    }),
);
