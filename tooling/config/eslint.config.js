import js from "@eslint/js";
import tseslint from "typescript-eslint";
import reactHooks from "eslint-plugin-react-hooks";

/**
 * Shared flat ESLint config for all ExtensionStart packages.
 * Consumers: `import base from "@extensionstart/config/eslint"` and spread it.
 *
 * A later config block that sets the same rule REPLACES its option list
 * (flat config does not merge them). An override of no-restricted-properties
 * or no-restricted-syntax must spread the lists below, or it switches these
 * bans off for the files it matches.
 */

// MV3 / CWS safety: innerHTML-style sinks are a review-rejection and XSS
// hazard inside extension UI. Render through React or textContent.
export const restrictedProperties = [
  { property: "innerHTML", message: "Use React rendering or textContent — innerHTML is banned (XSS/CWS review risk)." },
  { property: "outerHTML", message: "Use React rendering or textContent — outerHTML is banned (XSS/CWS review risk)." },
  {
    property: "insertAdjacentHTML",
    message: "Use React rendering — insertAdjacentHTML is banned (XSS/CWS review risk).",
  },
];

export const restrictedSyntax = [
  {
    selector: "JSXAttribute[name.name='dangerouslySetInnerHTML']",
    message: "dangerouslySetInnerHTML is banned in kit code.",
  },
  {
    // Keepalive hacks violate Chrome SW policy — the lint
    // half lands here; sanctioned mechanisms are documented in AGENTS.md.
    selector: "CallExpression[callee.type='MemberExpression'][callee.property.name='setInterval'] Literal[value=20000]",
    message:
      "Suspected service-worker keepalive hack — banned by Chrome policy. Use chrome.alarms / event-driven wakeups.",
  },
  {
    // Raw Tailwind palettes are disabled in the @theme
    // layer (assets/tailwind.css) — those classes compile to nothing.
    // Use the token scales: neutral / accent / success / warning / danger.
    selector:
      "Literal[value=/(gray|slate|zinc|stone|blue|indigo|sky|cyan|teal|emerald|green|lime|yellow|amber|orange|red|rose|pink|fuchsia|purple|violet)-(50|[1-9][05]0|950)/]",
    message:
      "Raw Tailwind palette class — use the token scales (neutral/accent/success/warning/danger) from assets/tailwind.css.",
  },
  {
    selector:
      "TemplateElement[value.raw=/(gray|slate|zinc|stone|blue|indigo|sky|cyan|teal|emerald|green|lime|yellow|amber|orange|red|rose|pink|fuchsia|purple|violet)-(50|[1-9][05]0|950)/]",
    message:
      "Raw Tailwind palette class — use the token scales (neutral/accent/success/warning/danger) from assets/tailwind.css.",
  },
];

// Package boundary: only public entrypoints may be imported across packages.
export const restrictedImportPatterns = [
  {
    group: ["@extensionstart/*/src/*", "@extensionstart/*/internal/*"],
    message: "Import the package's public entrypoint, not its internals.",
  },
];

export default tseslint.config(
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    plugins: { "react-hooks": reactHooks },
    rules: {
      ...reactHooks.configs.recommended.rules,

      // Dynamic code execution is the CWS remote-code rejection
      // class — banned at the source level; the built output is scanned too
      // (apps/extension/scripts/check-remote-code.mjs).
      "no-eval": "error",
      "no-implied-eval": "error",
      "no-new-func": "error",

      "no-restricted-properties": ["error", ...restrictedProperties],
      "no-restricted-syntax": ["error", ...restrictedSyntax],

      "no-restricted-imports": ["error", { patterns: restrictedImportPatterns }],
    },
  },
  {
    // Promises: an unhandled rejection in a service worker is silent, so a
    // fire-and-forget call says so with `void`, and nothing awaits a
    // non-promise or hands a promise where a plain callback is expected.
    // Type-aware: each file resolves through its nearest tsconfig.
    files: ["**/*.{ts,tsx,mts,cts}"],
    languageOptions: {
      parserOptions: { projectService: true },
    },
    rules: {
      "@typescript-eslint/no-floating-promises": "error",
      "@typescript-eslint/no-misused-promises": ["error", { checksVoidReturn: { attributes: false } }],
      "@typescript-eslint/await-thenable": "error",
    },
  },
  {
    // Interval timers in the background service worker are
    // either broken (they don't survive SW restarts) or a keepalive hack
    // (Chrome policy violation). Use defineAlarm from @extensionstart/core-ext.
    // Sanctioned lifetime-extension mechanisms: events, chrome.alarms,
    // offscreen documents with a valid reason (documented in AGENTS.md).
    files: ["**/entrypoints/background/**"],
    rules: {
      "no-restricted-globals": [
        "error",
        {
          name: "setInterval",
          message:
            "setInterval does not survive service-worker restarts and keepalive intervals violate Chrome policy — use defineAlarm (@extensionstart/core-ext).",
        },
      ],
      "no-restricted-syntax": [
        "error",
        ...restrictedSyntax,
        {
          selector: "CallExpression[callee.property.name='setInterval']",
          message:
            "setInterval does not survive service-worker restarts and keepalive intervals violate Chrome policy — use defineAlarm (@extensionstart/core-ext).",
        },
      ],
    },
  },
  {
    ignores: ["**/.wxt/**", "**/.output/**", "**/dist/**", "**/node_modules/**"],
  },
);
