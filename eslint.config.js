// The shared lint rules (tooling/config/eslint.config.js) for every
// workspace package without its own eslint.config.js: ESLint looks for a
// config from the directory it runs in up to the root.
export { default } from "./tooling/config/eslint.config.js";
