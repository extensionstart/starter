import { Toast } from "@base-ui-components/react/toast";
import type * as React from "react";

/** Wrap the app once; toasts are created via `useToast().add({...})`. */
const ToastProvider = Toast.Provider;

/** Returns the toast manager: `const toast = useToast(); toast.add({ title })`. */
const useToast = Toast.useToastManager;

/**
 * Each toast renders as an M3 snackbar: the inverse surface, extra-small
 * corner (4px), 48px minimum, one or two lines of body-medium text and a
 * close icon button. Snackbars carry no color of their own; `type` is kept
 * for callers, not painted.
 */
function ToastList() {
  const { toasts } = Toast.useToastManager();
  return toasts.map((toast) => (
    <Toast.Root
      key={toast.id}
      toast={toast}
      className="pointer-events-auto flex min-h-12 items-center gap-1 rounded-sm bg-foreground py-1 ps-4 pe-2 text-background shadow-lg transition-all duration-200 ease-standard data-[ending-style]:translate-y-2 data-[ending-style]:opacity-0 data-[starting-style]:translate-y-2 data-[starting-style]:opacity-0"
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
  /** Portal target — pass the shadow-root UI container when used in a content script. */
  container?: React.ComponentProps<typeof Toast.Portal>["container"];
}

/** Render once inside `ToastProvider`; snackbars stack at the bottom, 16px from the edges. */
function Toaster({ container }: ToasterProps) {
  return (
    <Toast.Portal container={container}>
      <Toast.Viewport className="fixed inset-x-4 bottom-4 z-50 mx-auto flex max-w-xl flex-col-reverse gap-2 outline-none">
        <ToastList />
      </Toast.Viewport>
    </Toast.Portal>
  );
}

export { ToastProvider, Toaster, useToast };
