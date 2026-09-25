// Avoid a build step by using the CDN, here check the latest version at:
// https://firebase.google.com/docs/web/learn-more#libraries-cdn

import { initializeApp } from "https://www.gstatic.com/firebasejs/12.3.0/firebase-app.js";
import {
  getAuth,
  signInWithPopup,
  GoogleAuthProvider,
} from "https://www.gstatic.com/firebasejs/12.3.0/firebase-auth.js";

// TODO: Replace with YOUR Firebase project config before sign-in will work.
// (The offscreen sign-in fallback loads THIS page from YOUR Firebase
// Hosting — paste the same web config you put in
// apps/extension/utils/firebase.ts, then deploy from backend/firebase-hosting:
//   firebase use <your-project-id> && firebase deploy --only hosting
// If you skip this, the sign-in popup opens and closes silently.)
const firebaseConfig = {
  apiKey: "PASTE_YOUR_FIREBASE_API_KEY",
  authDomain: "PASTE_YOUR_PROJECT.firebaseapp.com",
  projectId: "PASTE_YOUR_PROJECT_ID",
  storageBucket: "PASTE_YOUR_PROJECT.firebasestorage.app",
  messagingSenderId: "PASTE_YOUR_SENDER_ID",
  appId: "PASTE_YOUR_APP_ID",
};

initializeApp(firebaseConfig);
const auth = getAuth();

const PROVIDER = new GoogleAuthProvider();
// Always prompt the user to select an account
PROVIDER.setCustomParameters({
  prompt: "select_account",
});

// The extension's offscreen document frames this page. Only it gets an
// answer: a web page that frames this page is ignored.
const PARENT_ORIGIN = document.location.ancestorOrigins[0];

function reply(payload) {
  window.parent.postMessage(JSON.stringify(payload), PARENT_ORIGIN);
}

window.addEventListener("message", ({ data, origin }) => {
  if (!data?.initAuth || origin !== PARENT_ORIGIN || !origin.startsWith("chrome-extension://")) return;
  signInWithPopup(auth, PROVIDER)
    .then((result) => {
      // Only Google's tokens leave this page; the extension signs in with them.
      const credential = GoogleAuthProvider.credentialFromResult(result);
      reply({ idToken: credential?.idToken ?? null, accessToken: credential?.accessToken ?? null });
    })
    .catch((error) => reply({ error: error?.code ?? "auth/internal-error" }));
});
