import base, { restrictedImportPatterns, restrictedProperties } from "@extensionstart/config/eslint";

export default [
  ...base,
  // Node-run build/audit scripts and tests. store-assets/generate.mjs also
  // touches `document` — inside page.evaluate() callbacks that run in the browser.
  {
    files: ["scripts/**", "store-assets/**", "test/**"],
    languageOptions: {
      globals: { console: "readonly", process: "readonly", document: "readonly", URL: "readonly" },
    },
  },
  // Playwright fixtures use a `use` callback the react-hooks rule mistakes
  // for a React hook — there is no React in e2e specs.
  {
    files: ["e2e/**", "playwright.config.ts"],
    rules: {
      "react-hooks/rules-of-hooks": "off",
    },
  },
  // Tokens are background-only. UI surfaces and content scripts talk to the
  // backend through background messages (billingCheckout, access, …), never
  // with a token or an SDK client in hand, on either stack. (Flat config
  // replaces a rule's options: the shared lists are spread back in.)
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
              group: ["@/utils/firebase", "@/utils/supabase", "**/utils/firebase", "**/utils/supabase"],
              message:
                "The backend SDK clients are background-only — send a background message instead (see utils/messaging.ts).",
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
            "ID tokens are background-only — route the call through a background message (see utils/messaging.ts).",
        },
      ],
    },
  },
];
