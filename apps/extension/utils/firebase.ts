import { initializeApp } from "firebase/app";
import { getAuth } from "firebase/auth/web-extension";
import { getFirestore } from "firebase/firestore";

// TODO: your Firebase web app config (the setup wizard's Firebase step writes
// it, or copy it from Firebase console > Project settings > Your apps).
// Until then the extension still runs: sign-in and the backend features stay
// off, and the Account tab shows "Connect your Firebase project".
// Guide: https://extensionstart.com/docs/guides/auth/
const firebaseConfig = {
  apiKey: "PASTE_YOUR_FIREBASE_API_KEY",
  authDomain: "PASTE_YOUR_PROJECT.firebaseapp.com",
  projectId: "PASTE_YOUR_PROJECT_ID",
  storageBucket: "PASTE_YOUR_PROJECT.firebasestorage.app",
  messagingSenderId: "PASTE_YOUR_SENDER_ID",
  appId: "PASTE_YOUR_APP_ID",
};

// The WXT_FIREBASE_* variables override the config above, so a CI or demo
// build can inject a project without committing it (the e2e script pins the
// placeholders this way). You normally leave them unset.
const env = import.meta.env;
const config = {
  apiKey: env.WXT_FIREBASE_API_KEY ?? firebaseConfig.apiKey,
  authDomain: env.WXT_FIREBASE_AUTH_DOMAIN ?? firebaseConfig.authDomain,
  projectId: env.WXT_FIREBASE_PROJECT_ID ?? firebaseConfig.projectId,
  storageBucket: env.WXT_FIREBASE_STORAGE_BUCKET ?? firebaseConfig.storageBucket,
  messagingSenderId: env.WXT_FIREBASE_MESSAGING_SENDER_ID ?? firebaseConfig.messagingSenderId,
  appId: env.WXT_FIREBASE_APP_ID ?? firebaseConfig.appId,
};

/**
 * False while the placeholders are in place. The background skips everything
 * that would reach the network, and the UI shows the "Connect your Firebase
 * project" notice until this is true.
 */
export const firebaseConfigured = !config.apiKey.startsWith("PASTE_");

// Initializing with the placeholders is safe: nothing touches the network
// until an auth or Firestore call runs, and those check firebaseConfigured.
const app = initializeApp(config);
const auth = getAuth(app);
const db = getFirestore(app);

export { auth, db };
