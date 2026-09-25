import base from "@extensionstart/config/eslint";

/**
 * Buyer-site lint config, mirroring apps/web: the shared workspace config
 * covers the .ts sources; .astro files are excluded because the workspace
 * toolchain has no Astro ESLint parser (astro check typechecks them).
 */
export default [
  {
    ignores: ["dist/**", ".astro/**", "**/*.astro", "astro.config.mjs"],
  },
  ...base,
  {
    // The theme and install scripts are plain browser scripts served from public/.
    files: ["public/theme.js", "public/install.js"],
    languageOptions: {
      globals: {
        document: "readonly",
        localStorage: "readonly",
        matchMedia: "readonly",
        navigator: "readonly",
        location: "readonly",
        Element: "readonly",
      },
    },
  },
];
