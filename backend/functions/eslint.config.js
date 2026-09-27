// A relative import on purpose: Cloud Build installs this package with npm,
// which cannot resolve `workspace:*`, so package.json names no workspace package.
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
