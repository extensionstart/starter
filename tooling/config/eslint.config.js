import js from "@eslint/js";
import { defineConfig } from "eslint/config";
import tseslint from "typescript-eslint";
import reactHooks from "eslint-plugin-react-hooks";

/**
 * The shared flat ESLint config for every ExtensionStart package: import it
 * (`import base from "@extensionstart/config/eslint"`) and spread it.
 *
 * A later config block that sets the same rule replaces its option list,
 * because flat config does not merge them. An override of
 * no-restricted-properties or no-restricted-syntax must spread the lists
 * below, or it switches these bans off for the files it matches.
 */

// innerHTML-style sinks are an XSS hazard in extension UI and a common
// store review rejection. Render through React or textContent.
export const restrictedProperties = [
  { property: "innerHTML", message: "Use React rendering or textContent: innerHTML is banned (XSS/CWS review risk)." },
  { property: "outerHTML", message: "Use React rendering or textContent: outerHTML is banned (XSS/CWS review risk)." },
  {
    property: "insertAdjacentHTML",
    message: "Use React rendering: insertAdjacentHTML is banned (XSS/CWS review risk).",
  },
];

export const restrictedSyntax = [
  {
    selector: "JSXAttribute[name.name='dangerouslySetInnerHTML']",
    message: "dangerouslySetInnerHTML is banned in kit code.",
  },
  {
    // A service-worker keepalive (a 20s interval) violates Chrome policy.
    // Events and chrome.alarms are the sanctioned ways to wake up (AGENTS.md).
    selector: "CallExpression[callee.type='MemberExpression'][callee.property.name='setInterval'] Literal[value=20000]",
    message:
      "Suspected service-worker keepalive hack, banned by Chrome policy. Use chrome.alarms or event-driven wakeups.",
  },
  {
    // The stock Tailwind palettes are switched off in assets/tailwind.css,
    // so these classes compile to nothing.
    selector:
      "Literal[value=/(gray|slate|zinc|stone|blue|indigo|sky|cyan|teal|emerald|green|lime|yellow|amber|orange|red|rose|pink|fuchsia|purple|violet)-(50|[1-9][05]0|950)/]",
    message:
      "Raw Tailwind palette class: use the token scales (neutral/accent/success/warning/danger) from assets/tailwind.css.",
  },
  {
    selector:
      "TemplateElement[value.raw=/(gray|slate|zinc|stone|blue|indigo|sky|cyan|teal|emerald|green|lime|yellow|amber|orange|red|rose|pink|fuchsia|purple|violet)-(50|[1-9][05]0|950)/]",
    message:
      "Raw Tailwind palette class: use the token scales (neutral/accent/success/warning/danger) from assets/tailwind.css.",
  },
];

// Across packages, import only the public entrypoints.
export const restrictedImportPatterns = [
  {
    group: ["@extensionstart/*/src/*", "@extensionstart/*/internal/*"],
    message: "Import the package's public entrypoint, not its internals.",
  },
];

export default defineConfig(
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    // The plugin's rules without its presets: their nested `flat` shape does
    // not fit ESLint's Plugin type, and the kit picks its rules below.
    plugins: { "react-hooks": { meta: reactHooks.meta, rules: reactHooks.rules } },
    rules: {
      // The two rules of hooks. The plugin's recommended set also carries the
      // React Compiler rules, which assume the compiler; the kit does not use it.
      "react-hooks/rules-of-hooks": "error",
      "react-hooks/exhaustive-deps": "warn",

      // Dynamic code execution is what the store rejects as remote code. It
      // is banned in the source here, and the built output is scanned too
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
    // An unhandled rejection in a service worker is silent, so a
    // fire-and-forget call says so with `void`, and nothing awaits a
    // non-promise or hands a promise where a plain callback is expected.
    // These rules are type-aware: each file resolves its nearest tsconfig.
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
    // An interval in the background service worker either breaks (it does
    // not survive a restart) or is a keepalive hack (against Chrome policy).
    // Use defineAlarm from @extensionstart/core-ext. The sanctioned ways to
    // stay alive are events, chrome.alarms, and an offscreen document with a
    // valid reason (AGENTS.md).
    files: ["**/entrypoints/background/**"],
    rules: {
      "no-restricted-globals": [
        "error",
        {
          name: "setInterval",
          message:
            "setInterval does not survive service-worker restarts and keepalive intervals violate Chrome policy: use defineAlarm (@extensionstart/core-ext).",
        },
      ],
      "no-restricted-syntax": [
        "error",
        ...restrictedSyntax,
        {
          selector: "CallExpression[callee.property.name='setInterval']",
          message:
            "setInterval does not survive service-worker restarts and keepalive intervals violate Chrome policy: use defineAlarm (@extensionstart/core-ext).",
        },
      ],
    },
  },
  {
    ignores: ["**/.wxt/**", "**/.output/**", "**/dist/**", "**/node_modules/**"],
  },
);
