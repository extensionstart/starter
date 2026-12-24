/**
 * The kit's shadow-UI mount for content scripts: WXT's createShadowRootUi
 * (`:host { all: initial }` isolation), plus the defenses against what page
 * CSS can still reach, plus the React setup every mount repeats.
 * - Stacking: the host sits in the browser's top layer (Popover API), above
 *   any z-index the page sets; without the API, the host's maximum z-index
 *   applies (assets/shadow-host.css). UI inside positions itself with
 *   `fixed` against the viewport, like the status card.
 * - Text: the wrapper sets the font, size and color an extension page gets
 *   from its <html>. The isolation clears them, which leaves black Times.
 * - Font size: rem resolves against the page's <html> font size even inside
 *   a shadow root. The build converts rem to px (wxt.config.ts), and the
 *   wrapper's 16px (text-base) covers any em math left.
 * - Theme: the wrapper follows the settings store, never the page's classes.
 * - Portals: an overlay portaled to document.body leaves the shadow root and
 *   its styles. `render(container)` gets the wrapper: pass it as the
 *   `container` of a Toaster or overlay.
 * - Clicks: the page's scripts can reach into this shadow root, so only a
 *   click the user made gets through. Without that, any page could press your
 *   buttons and spend the user's free uses or credits.
 */
import "~/assets/shadow-host.css";
import type { ReactNode } from "react";
import ReactDOM from "react-dom/client";
import { createShadowRootUi } from "#imports";
import type { ContentScriptContext, ShadowRootContentScriptUi } from "#imports";
import { followTheme } from "@/utils/theme";

export interface MountShadowUiOptions {
  /** Custom-element tag for the host (lowercase, hyphenated). */
  name: string;
  /** @default "body" */
  anchor?: string;
  /**
   * Where the host lands inside the anchor. Last by default: without the
   * top layer, a page element at the same z-index wins on DOM order, so
   * later is better.
   * @default "last"
   */
  append?: "first" | "last";
  render(container: HTMLElement): ReactNode;
}

interface Mounted {
  root: ReactDOM.Root;
  wrapper: HTMLDivElement;
  stopTheme: () => void;
}

/**
 * Promotes the host into the top layer, above every z-index on the page
 * (Popover API: Chrome 114+, Firefox 125+, Safari 17+). Sites pin chat
 * widgets and cookie banners at z-index 2147483647, and a host at the same
 * value would tie and lose on DOM order. Older browsers keep the z-index
 * fallback from assets/shadow-host.css.
 */
function promoteToTopLayer(host: HTMLElement): void {
  if (typeof host.showPopover !== "function") return;
  host.popover = "manual";
  try {
    host.showPopover();
  } catch {
    // Already open or not connected: the z-index fallback stands.
  }
}

export async function mountShadowUi(
  ctx: ContentScriptContext,
  options: MountShadowUiOptions,
): Promise<ShadowRootContentScriptUi<Mounted>> {
  const ui = await createShadowRootUi<Mounted>(ctx, {
    name: options.name,
    position: "inline", // the host positions itself: assets/shadow-host.css
    anchor: options.anchor ?? "body",
    append: options.append ?? "last",
    onMount: (container, shadow, shadowHost) => {
      const usersOnly = (event: Event) => {
        if (!event.isTrusted) event.stopImmediatePropagation();
      };
      shadow.addEventListener("click", usersOnly, { capture: true });
      promoteToTopLayer(shadowHost);
      const wrapper = document.createElement("div");
      wrapper.className = "font-sans text-base text-foreground";
      container.append(wrapper);
      const stopTheme = followTheme(wrapper);
      const root = ReactDOM.createRoot(wrapper);
      root.render(options.render(wrapper));
      return { root, wrapper, stopTheme };
    },
    onRemove: (mounted) => {
      mounted?.stopTheme();
      mounted?.root.unmount();
      mounted?.wrapper.remove();
    },
  });
  ui.mount();
  return ui;
}
