// The site's entire JavaScript budget: theme init + theme toggle.
// Loaded as a blocking script in <head> so the correct theme class is on
// <html> before first paint (no flash). Preference persists in localStorage;
// with no stored preference the OS setting (prefers-color-scheme) wins.
(() => {
  const root = document.documentElement;
  let stored = null;
  try {
    stored = localStorage.getItem("theme");
  } catch {
    /* storage blocked — fall back to the OS preference */
  }
  const dark = stored ? stored === "dark" : matchMedia("(prefers-color-scheme: dark)").matches;
  root.classList.toggle("dark", dark);

  // Delegated so the listener can attach before the header exists.
  document.addEventListener("click", (event) => {
    const target = event.target instanceof Element ? event.target.closest("[data-theme-toggle]") : null;
    if (!target) return;
    const nowDark = root.classList.toggle("dark");
    try {
      localStorage.setItem("theme", nowDark ? "dark" : "light");
    } catch {
      /* non-persistent is fine */
    }
  });
})();
