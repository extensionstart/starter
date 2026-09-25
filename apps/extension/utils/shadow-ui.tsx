/**
 * The kit-standard shadow-UI mount. Wraps WXT's createShadowRootUi
 * (`:host { all: initial }` isolation) with the defenses page CSS can still
 * pierce and the React plumbing every mount repeats:
 *
 * - stacking: the host sits in the browser's top layer (Popover API), above
 *   every z-index the page can set; without the API the host's own maximum
 *   z-index applies (assets/shadow-host.css). UI inside positions itself
 *   with `fixed` against the viewport, like the status card.
 * - rem leak: rem resolves against the HOST page's <html> font-size even
 *   inside a shadow root. WXT converts rem→px at build; the wrapper also
 *   pins font-size:16px so any leftover em/rem math stays sane.
 * - theme: class-strategy dark mode applied to the wrapper from the
 *   settings store (host page classes must never decide our theme).
 * - portals: overlays must not portal to document.body (outside the shadow
 *   root = unstyled + page CSS). `render(container)` receives the wrapper —
 *   pass it to Toaster/overlay `container` props.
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
 * Promote the host into the top layer, above every z-index on the page
 * (Popover API: Chrome 114+, Firefox 125+, Safari 17+). Sites pin chat
 * widgets and cookie banners at z-index 2147483647; a host at the same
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
    onMount: (container, _shadow, shadowHost) => {
      promoteToTopLayer(shadowHost);
      const wrapper = document.createElement("div");
      wrapper.style.fontSize = "16px"; // rem/em base, independent of the host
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
