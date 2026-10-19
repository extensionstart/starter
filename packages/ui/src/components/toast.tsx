import { Toast } from "@base-ui/react/toast";
import type * as React from "react";

/**
 * Wrap the app once, then add toasts with `useToast().add({...})`. One
 * snackbar shows at a time, as M3 has it: a new one replaces the one on
 * screen (Base UI marks the older ones `data-limited`, and they hide).
 */
function ToastProvider(props: React.ComponentProps<typeof Toast.Provider>) {
  return <Toast.Provider limit={1} {...props} />;
}

/** The toast manager: `const toast = useToast(); toast.add({ title })`. */
const useToast = Toast.useToastManager;

/**
 * Each toast renders as an M3 snackbar: the inverse surface, extra-small
 * corner (4px), 48px minimum, one or two lines of body-medium text and a
 * close icon button. Snackbars have no color of their own, so a toast's
 * `type` is accepted but not painted. Base UI gives each one
 * role="dialog" with aria-modal="false"; a test that looks for an open
 * wall matches aria-modal="true" (Modal's), so a snackbar never counts.
 */
function ToastList() {
  const { toasts } = Toast.useToastManager();
  return toasts.map((toast) => (
    <Toast.Root
      key={toast.id}
      toast={toast}
      className="pointer-events-auto flex min-h-12 items-center gap-1 rounded-sm bg-foreground py-1 ps-4 pe-2 text-background shadow-lg transition-all duration-200 ease-standard data-[ending-style]:translate-y-2 data-[ending-style]:opacity-0 data-[starting-style]:translate-y-2 data-[starting-style]:opacity-0 data-[limited]:hidden"
    >
      <div className="min-w-0 flex-1 py-2.5 text-sm">
        <Toast.Title className="text-sm" />
        <Toast.Description className="text-sm opacity-80" />
      </div>
      <Toast.Close
        aria-label="Close notification"
        className="state-layer relative grid size-10 shrink-0 cursor-pointer place-items-center rounded-full focus-visible:outline-2 focus-visible:outline-background"
      >
        <svg
          viewBox="0 0 24 24"
          className="size-5"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          aria-hidden="true"
        >
          <path d="M18 6 6 18M6 6l12 12" />
        </svg>
      </Toast.Close>
    </Toast.Root>
  ));
}

interface ToasterProps {
  /** The portal target. In a content script, pass the shadow-root UI container. */
  container?: React.ComponentProps<typeof Toast.Portal>["container"];
}

/**
 * Render once inside `ToastProvider`; the snackbar sits at the bottom, 16px
 * from the edges. Its layer is under Modal's (z-40 to z-50), so a wall that
 * follows a snackbar covers it and takes the clicks.
 */
function Toaster({ container }: ToasterProps) {
  return (
    <Toast.Portal container={container}>
      <Toast.Viewport className="fixed inset-x-4 bottom-4 z-40 mx-auto flex max-w-xl flex-col-reverse gap-2 outline-none">
        <ToastList />
      </Toast.Viewport>
    </Toast.Portal>
  );
}

export { ToastProvider, Toaster, useToast };
