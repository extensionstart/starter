// The page the offscreen sign-in fallback frames. It loads Firebase from
// Google's CDN to avoid a build step: this is a hosted web page, not
// extension code, so the remote-code rule does not apply. Newer versions:
// https://firebase.google.com/docs/web/learn-more#libraries-cdn

import { initializeApp } from "https://www.gstatic.com/firebasejs/12.3.0/firebase-app.js";
import {
  getAuth,
  signInWithPopup,
  GoogleAuthProvider,
} from "https://www.gstatic.com/firebasejs/12.3.0/firebase-auth.js";

// TODO: Paste your Firebase web config here, the same one as in
// apps/extension/utils/firebase.ts (the wizard's Firebase step does it for
// you), then deploy from backend/firebase-hosting:
//   firebase use <your-project-id> && firebase deploy --only hosting
// Until then the sign-in popup opens and closes without signing in.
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
// Always ask which account to use.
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
