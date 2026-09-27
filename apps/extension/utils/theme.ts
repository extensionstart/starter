import { settings, type ThemeSetting } from "@/utils/settings";

/**
 * Keeps the `dark` class on `element` in sync with the theme setting (`auto`
 * follows the OS) and returns a cleanup function. Extension pages pass their
 * <html> (hooks/useTheme.ts). A content script passes its shadow wrapper:
 * inside a shadow root the dark variant cannot see an <html> of ours, and
 * the page's own classes must never pick our theme.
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
