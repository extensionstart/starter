import { useLayoutEffect, useRef, type ReactNode } from "react";
import type * as React from "react";
import { cn } from "../lib/cn";
import { Button } from "./button";

/** The overlay's `p-4`, above and below the box. */
const OVERLAY_PADDING = 32;
/** Chrome and Firefox cap an action popup at this height; past it the overlay scrolls instead. */
const POPUP_MAX_HEIGHT = 600;

/** A document the browser sizes to its content: an extension page, never a host page. */
function isExtensionDocument(doc: Document): boolean {
  return /-extension:$/.test(doc.defaultView?.location.protocol ?? "");
}

const FOCUSABLE =
  'button:not(:disabled), [href], input:not(:disabled), select, textarea, [tabindex]:not([tabindex="-1"])';

/** The focused element in `node`'s tree: its shadow root's in a content script, else the document's. */
function focusedIn(node: Node): Element | null {
  const root = node.getRootNode();
  return root instanceof ShadowRoot || root instanceof Document ? root.activeElement : null;
}

interface ModalProps {
  /** The dialog's title, shown in the header row and used as its accessible name. */
  label: string;
  /** The product's logo (a 32px mark) at the start of the header row. */
  mark: ReactNode;
  /** Closes the dialog: the X at the end of the header row, the `closeLabel` text button, and Escape. */
  onClose: () => void;
  /** The dismissing text button ("Maybe later"), last. */
  closeLabel?: string | undefined;
  /** The confirming button, full width under the content; a footnote may follow it. */
  action?: ReactNode;
  /** The content under the header row: DialogBody and anything that goes above the actions. */
  children: ReactNode;
}

/**
 * A dialog over the current surface: the container (28px corner, 24px
 * padding, on the blurred scrim) holding the header row (`mark`, the title,
 * the X), `children`, then the actions stacked full width: `action`, then
 * the `closeLabel` text button, so neither moves when a label changes.
 * Every dialog closes the same way, also while its action runs: the X, the
 * `closeLabel` button, and Escape. The overlay is fixed in the local tree,
 * no portal, so the same markup renders in an extension page and in a
 * content script's shadow root.
 *
 * A plain fixed overlay goes wrong in an extension popup, which the browser
 * sizes to its document: a fixed element never counts toward that size, so
 * a dialog taller than the content behind it is clipped at both ends with
 * its buttons out of reach, and the popup never grows. While mounted in an
 * extension page, the <html> element takes the box's height as its
 * min-height, so the popup grows to fit; past the popup height cap the
 * overlay scrolls. A host page's document is never touched: the content
 * script's shadow root lives in it.
 */
export function Modal({ label, mark, onClose, closeLabel, action, children }: ModalProps) {
  const box = useRef<HTMLDivElement>(null);

  // Focus moves into the dialog and back to where it was when it closes. On
  // a host page it moves only from our own UI (which shows as its shadow
  // host) or when nothing is focused: a dialog must not take the text field
  // someone is typing in.
  useLayoutEffect(() => {
    const node = box.current;
    if (!node) return;
    const doc = node.ownerDocument;
    const root = node.getRootNode();
    const ours = [null, doc.body, root instanceof ShadowRoot ? root.host : null];
    if (!isExtensionDocument(doc) && !ours.includes(doc.activeElement)) return;
    const previous = focusedIn(node);
    node.focus();
    return () => {
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, []);

  // A button that disables itself while it works drops the focus out of the
  // dialog, and Escape and Tab with it: the box takes it.
  useLayoutEffect(() => {
    const node = box.current;
    if (node && focusedIn(node)?.matches(":disabled")) node.focus();
  });

  // Escape closes, and Tab cycles inside the dialog.
  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === "Escape") {
      event.stopPropagation();
      event.preventDefault(); // or the browser closes the whole popup
      onClose();
      return;
    }
    const node = box.current;
    if (event.key !== "Tab" || !node) return;
    const focusable = [...node.querySelectorAll<HTMLElement>(FOCUSABLE)];
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (!first || !last) return;
    const current = focusedIn(node);
    if (event.shiftKey && (current === first || current === node)) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && current === last) {
      event.preventDefault();
      first.focus();
    }
  };

  useLayoutEffect(() => {
    const node = box.current;
    if (!node || !isExtensionDocument(node.ownerDocument)) return;
    const root = node.ownerDocument.documentElement;
    const previous = root.style.minHeight;
    const fit = () => {
      const needed = Math.ceil(node.getBoundingClientRect().height) + OVERLAY_PADDING;
      root.style.minHeight = `${Math.min(needed, POPUP_MAX_HEIGHT)}px`;
    };
    fit();
    // A resize refits in the next frame, never inside the observer callback:
    // the new height resizes the popup, a scrollbar comes or goes, the box
    // rewraps, and a second resize in the same frame is what the browser
    // reports as "ResizeObserver loop completed with undelivered notifications".
    let frame = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(fit);
    });
    observer.observe(node);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
      root.style.minHeight = previous;
    };
  }, []);

  const dismiss = closeLabel ? (
    <Button variant="ghost" className="text-muted-foreground" onClick={onClose}>
      {closeLabel}
    </Button>
  ) : null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={label}
      onKeyDown={onKeyDown}
      className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/32 p-4 backdrop-blur"
    >
      <div
        ref={box}
        tabIndex={-1}
        className="relative my-auto w-full max-w-sm rounded-3xl bg-background p-6 text-foreground shadow-xl outline-none"
      >
        <div className="flex min-h-10 items-center gap-3">
          <span className="flex shrink-0 items-center">{mark}</span>
          <h2 className="min-w-0 flex-1 text-xl leading-7 font-medium text-foreground">{label}</h2>
          {/* Pulled 8px into the padding, so its glyph lines up with the content's edge the way the mark does. */}
          <Button
            variant="ghost"
            size="icon"
            aria-label="Close"
            className="-me-2 text-muted-foreground"
            onClick={onClose}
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
          </Button>
        </div>
        {children}
        {(dismiss || action) && (
          <div className="mt-6 flex flex-col gap-2 *:w-full">
            {action}
            {dismiss}
          </div>
        )}
      </div>
    </div>
  );
}

/** Supporting text under the headline: body medium in muted-foreground. */
export function DialogBody({ className, ...props }: React.ComponentProps<"p">) {
  return <p className={cn("mt-2 text-sm text-muted-foreground", className)} {...props} />;
}
