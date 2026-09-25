// Relative import on purpose, as in backend/functions: create-extstart is
// published on its own, so it depends on no workspace package.
import globals from "globals";
import base from "../config/eslint.config.js";

export default [
  ...base,
  {
    // Plain Node ESM: the wizard, its lib, and its node:test suites.
    languageOptions: { globals: globals.node },
  },
];
