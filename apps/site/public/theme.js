// The theme and its toggle. Loaded as a blocking script in <head>, so the
// theme class is on <html> before the first paint. A choice stored in
// localStorage wins; without one, the OS setting (prefers-color-scheme) does.
(() => {
  const root = document.documentElement;
  let stored = null;
  try {
    stored = localStorage.getItem("theme");
  } catch {
    // Storage is blocked: the OS preference applies.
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
      // Storage is blocked: the choice applies to this page only.
    }
  });
})();
