import { useEffect, useLayoutEffect, useState } from "react";
import { settings, type ThemeSetting } from "@/utils/settings";
import { followTheme } from "@/utils/theme";

/** The theme setting for a control (the Settings tab): `auto` follows the OS. */
export function useTheme() {
  const [theme, setThemeState] = useState<ThemeSetting>("auto");

  useEffect(() => {
    let mounted = true;
    void settings.ready.then(() => {
      if (mounted) setThemeState(settings.get().theme);
    });
    const unsubscribe = settings.subscribe((value) => {
      if (mounted) setThemeState(value.theme);
    });
    return () => {
      mounted = false;
      unsubscribe();
    };
  }, []);

  const setTheme = (next: ThemeSetting) => {
    setThemeState(next);
    void settings.set({ theme: next });
  };

  return { theme, setTheme };
}

/**
 * Keeps `.dark` on this page's <html> in sync (see the @custom-variant in
 * assets/tailwind.css). Call once per surface root; a layout effect, so the
 * class is on before the first paint.
 */
export function useApplyTheme() {
  useLayoutEffect(() => followTheme(document.documentElement), []);
}
