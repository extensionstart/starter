import base, { restrictedImportPatterns, restrictedProperties } from "@extensionstart/config/eslint";

export default [
  ...base,
  // Node-run build and audit scripts, and tests. store-assets/generate.mjs also
  // uses `document`, inside page.evaluate() callbacks that run in the browser.
  {
    files: ["scripts/**", "store-assets/**", "test/**"],
    languageOptions: {
      globals: { console: "readonly", process: "readonly", document: "readonly", URL: "readonly" },
    },
  },
  // Playwright fixtures take a `use` callback the react-hooks rule mistakes
  // for a React hook; there is no React in the e2e specs.
  {
    files: ["e2e/**", "playwright.config.ts"],
    rules: {
      "react-hooks/rules-of-hooks": "off",
    },
  },
  // Tokens and backend SDK clients are background-only. UI surfaces and
  // content scripts reach the backend through background messages
  // (utils/messaging.ts), on any stack. A flat-config block replaces a rule's
  // whole option list, so the shared lists are spread back in
  // (test/eslint-config.test.ts checks they survive).
  {
    files: ["**/*.{ts,tsx}"],
    ignores: ["entrypoints/background/**", "entrypoints/offscreen/**", "test/**"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            ...restrictedImportPatterns,
            {
              group: [
                "@/utils/firebase", // module:backend-firebase
                "**/utils/firebase", // module:backend-firebase
                "@/utils/supabase", // module:backend-supabase
                "**/utils/supabase", // module:backend-supabase
              ],
              message:
                "The backend SDK clients are background-only: send a background message instead (see utils/messaging.ts).",
            },
          ],
        },
      ],
      "no-restricted-properties": [
        "error",
        ...restrictedProperties,
        {
          property: "getIdToken",
          message:
            "ID tokens are background-only: route the call through a background message (see utils/messaging.ts).",
        },
      ],
    },
  },
];
