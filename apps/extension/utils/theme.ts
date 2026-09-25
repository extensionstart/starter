import { settings, type ThemeSetting } from "@/utils/settings";

/**
 * Keeps the `dark` class on `element` in sync with the theme setting and the
 * OS preference (`auto` follows the OS); returns a cleanup function. Pages
 * pass their <html> (hooks/useTheme.ts); content scripts pass the shadow
 * root's wrapper, because inside a shadow root the class-strategy dark
 * variant can't see the extension's <html>, and the host page's classes must
 * never decide our theme (`.dark *` matches everything under the wrapper).
 */
export function followTheme(element: HTMLElement): () => void {
  const media = window.matchMedia("(prefers-color-scheme: dark)");
  let theme: ThemeSetting = "auto";

  const apply = () => {
    element.classList.toggle("dark", theme === "dark" || (theme === "auto" && media.matches));
  };

  // The default applies before the setting hydrates, so a dark-OS user
  // never sees a light first frame.
  apply();
  void settings.ready.then(() => {
    theme = settings.get().theme;
    apply();
  });
  const unsubscribe = settings.subscribe((value) => {
    theme = value.theme;
    apply();
  });
  media.addEventListener("change", apply);

  return () => {
    unsubscribe();
    media.removeEventListener("change", apply);
  };
}
