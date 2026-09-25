// Relative import on purpose: Firebase packs this package standalone and
// Cloud Build installs it with npm, which cannot resolve `workspace:*`
// deps — so no workspace packages may appear in package.json here.
import base from "../../tooling/config/eslint.config.js";

export default [
  ...base,
  // The deploy guards, the doctor and its checks run under Node.
  {
    files: ["scripts/**/*.mjs"],
    languageOptions: {
      globals: {
        console: "readonly",
        process: "readonly",
        fetch: "readonly",
        Buffer: "readonly",
        URL: "readonly",
        URLSearchParams: "readonly",
      },
    },
  },
];
