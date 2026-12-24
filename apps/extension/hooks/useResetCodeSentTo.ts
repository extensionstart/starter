// module:backend-supabase
import { useSyncExternalStore } from "react";
import { defineStorageView } from "@extensionstart/core-ext";

const KEY = "resetCodeSentTo";
const view = defineStorageView(KEY, (raw) => (typeof raw === "string" ? raw : null), { area: "session" });

const setSentTo = (email: string | null) =>
  void (email === null ? browser.storage.session.remove(KEY) : browser.storage.session.set({ [KEY]: email }));

/**
 * The address a password reset code went to, while the code waits to be
 * typed in. It outlives the page: opening the email closes the popup, and
 * the step must still be there when the user comes back with the code.
 */
export default function useResetCodeSentTo() {
  return [useSyncExternalStore(view.subscribe, view.getSnapshot), setSentTo] as const;
}
