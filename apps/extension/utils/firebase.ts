import { initializeApp } from "firebase/app";
import { getAuth } from "firebase/auth/web-extension";
import { getFirestore } from "firebase/firestore";

// TODO: Replace with YOUR Firebase project config before sign-in will work.
// (Firebase console → Project settings → Your apps → add a Web app → copy the
// config object over the placeholders below. Until you do, the extension
// still boots and runs — auth, billing, and broadcasts stay disabled and the
// UI shows a "Connect your Firebase project" notice. See
// https://extensionstart.com/docs/guides/auth/)
const firebaseConfig = {
  apiKey: "PASTE_YOUR_FIREBASE_API_KEY",
  authDomain: "PASTE_YOUR_PROJECT.firebaseapp.com",
  projectId: "PASTE_YOUR_PROJECT_ID",
  storageBucket: "PASTE_YOUR_PROJECT.firebasestorage.app",
  messagingSenderId: "PASTE_YOUR_SENDER_ID",
  appId: "PASTE_YOUR_APP_ID",
};

// Internal/CI override — buyers: paste your config above instead. These
// WXT_FIREBASE_* env vars exist so ExtensionStart's own demo/CI builds can
// inject a project without committing one (backend/README.md, seller note).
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
 * False while the placeholder config above is still in place. Background
 * modules skip Firebase work that would hit the network (anonymous sign-in,
 * the broadcasts Firestore listener, token ops) and the UI shows the
 * "Connect your Firebase project" state until this flips true.
 */
export const firebaseConfigured = !config.apiKey.startsWith("PASTE_");

// Initializing with placeholder strings is safe: nothing touches the network
// until an auth/Firestore operation runs, and those are guarded above.
const app = initializeApp(config);
const auth = getAuth(app);
const db = getFirestore(app);

export { auth, db };
