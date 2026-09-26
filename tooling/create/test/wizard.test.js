/**
 * The wizard end to end, on a small fixture kit: a copy of this wizard
 * inside a temp tree with a handful of modules, run as a child process the
 * way a buyer runs it. No git, no network, no CLI: PATH and HOME are an
 * empty temp folder (node's own bin folder can hold a global firebase CLI),
 * so the firebase CLI, git, and a Supabase login all read as absent.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const wizardDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const manifest = (fields) => JSON.stringify(fields, null, 2) + "\n";

/** The fixture kit: file path → content. */
const KIT = {
  "pnpm-workspace.yaml": 'packages:\n  - "apps/*"\n  - "packages/*"\n  - "backend/*"\n',
  "apps/extension/package.json": manifest({
    name: "@acme/extension",
    dependencies: { "@supabase/supabase-js": "^2", firebase: "^12" },
  }),
  "apps/extension/wxt.config.ts": "export default {\n  permissions: ['storage', 'sidePanel', 'alarms'],\n};\n",
  "apps/extension/assets/tailwind.css": '@import "tailwindcss";\n@import "../../../packages/ui/palettes/ember.css";\n',
  "packages/ui/palettes/ember.css": "@theme {\n  --color-accent-800: #dd2c00;\n}\n",
  "packages/ui/palettes/blue.css": "@theme {\n  --color-accent-800: #1e40af;\n}\n",
  "apps/extension/.env.example": [
    "# Backend",
    "WXT_API_URL= # TODO",
    "",
    "# Stack",
    "WXT_BACKEND=firebase",
    "",
    "# Supabase",
    "WXT_SUPABASE_URL=",
    "",
    "# Billing",
    "WXT_PREMIUM=true",
    "",
  ].join("\n"),
  "apps/extension/site.config.ts": `export const siteConfig = {
  name: "ExtensionStart",
  description: "Browser extension built with ExtensionStart",
  supportEmail: "support@extensionstart.com",
  urls: {
    docs: "https://extensionstart.com/docs",
    privacy: "https://extensionstart.com/privacy",
  },
  store: {
    paidDisclosure: "",
  },
  auth: {
    signIn: "when-needed" as SignInPolicy,
  },
  pricing: {
    plans: [
      { lookupKey: "premium_monthly", name: "Monthly" },
      { lookupKey: "premium_yearly", name: "Annual" },
      { lookupKey: "premium_lifetime", name: "Lifetime" },
    ],
  },
};
`,
  "apps/extension/paywall.config.ts": `export const paywallConfig = {
  features: {
    "your-free-action": { free: 10, per: "ever" }, // 10 free uses, then the wall
    "premium-demo": "pro", // Pro only: the wall appears on click
  },
  trial: false,
  prompt: false,
};
`,
  "apps/extension/entrypoints/background/index.ts": [
    "import './prices'; // module:billing",
    "import './paywall'; // module:paywall",
    "import './uninstall'; // module:uninstall-feedback",
    "// module:sidepanel:start",
    "browser.sidePanel?.setPanelBehavior({ openPanelOnActionClick: true });",
    "// module:sidepanel:end",
    "",
  ].join("\n"),
  "apps/extension/entrypoints/background/prices.ts": "export {};\n",
  "apps/extension/entrypoints/background/paywall.ts": "export {};\n",
  "apps/extension/entrypoints/background/uninstall.ts": "export {};\n",
  "apps/extension/entrypoints/sidepanel/main.tsx": "export {};\n",
  "apps/extension/modules/sidepanel/module.json": manifest({
    id: "sidepanel",
    title: "Side panel",
    description: "The hub in Chrome's side panel.",
    files: ["apps/extension/entrypoints/sidepanel/**", "apps/extension/modules/sidepanel/**"],
    wiring: ["apps/extension/entrypoints/background/index.ts"],
    permissions: ["sidePanel"],
  }),
  "apps/extension/modules/uninstall-feedback/module.json": manifest({
    id: "uninstall-feedback",
    title: "Uninstall survey",
    description: "A survey page on uninstall.",
    files: ["apps/extension/entrypoints/background/uninstall.ts", "apps/extension/modules/uninstall-feedback/**"],
    dependsOn: ["backend-firebase"],
    wiring: ["apps/extension/entrypoints/background/index.ts"],
  }),
  "packages/core-ext/module.json": manifest({
    id: "core-ext",
    title: "Extension core",
    description: "Stores and messaging.",
    removable: false,
    files: ["packages/core-ext/**"],
    permissions: ["storage"],
  }),
  "packages/core-billing/module.json": manifest({
    id: "billing",
    title: "Billing",
    description: "Checkout and entitlements.",
    files: ["packages/core-billing/**", "apps/extension/entrypoints/background/prices.ts"],
    wiring: ["apps/extension/entrypoints/background/index.ts"],
    env: [{ name: "WXT_PREMIUM" }],
  }),
  "packages/paywall/module.json": manifest({
    id: "paywall",
    title: "Paywall",
    description: "Walls and allowances.",
    files: [
      "packages/paywall/**",
      "apps/extension/paywall.config.ts",
      "apps/extension/entrypoints/background/paywall.ts",
    ],
    dependsOn: ["billing"],
    wiring: ["apps/extension/entrypoints/background/index.ts"],
    permissions: ["alarms"],
  }),
  "apps/site/module.json": manifest({
    id: "site",
    title: "Website",
    description: "Your website.",
    files: ["apps/site/**"],
  }),
  "apps/site/src/site.ts": 'export const site = {\n  name: "ExtensionStart",\n  url: "https://example.com",\n};\n',
  "backend/functions/module.json": manifest({
    id: "backend-firebase",
    title: "Firebase backend",
    description: "Cloud Functions and Firestore.",
    files: ["backend/functions/**"],
    npmDependencies: { firebase: "^12" },
  }),
  "backend/functions/.env.example": "BILLING_TRIAL_DAYS=0\n#PAYMENT_PROVIDER=stripe\n#BILLING_DISABLED=true\n",
  "backend/supabase/module.json": manifest({
    id: "backend-supabase",
    title: "Supabase backend",
    description: "Edge Functions and Postgres.",
    files: ["backend/supabase/**"],
    npmDependencies: { "@supabase/supabase-js": "^2" },
    env: [{ name: "WXT_BACKEND" }, { name: "WXT_SUPABASE_URL" }],
  }),
  "apps/web/module.json": manifest({
    id: "web",
    title: "Seller site",
    description: "Internal.",
    internal: true,
    files: ["apps/web/**"],
  }),
};

/**
 * A temp copy of the fixture kit with this wizard inside it.
 * @param {Record<string, string | null>} [overrides] path → content (null removes the file)
 */
function makeKit(overrides = {}) {
  const root = mkdtempSync(join(tmpdir(), "extstart-kit-"));
  for (const [path, content] of Object.entries({ ...KIT, ...overrides })) {
    if (content === null) continue;
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  cpSync(join(wizardDir, "index.js"), join(root, "tooling/create/index.js"));
  cpSync(join(wizardDir, "lib"), join(root, "tooling/create/lib"), { recursive: true });
  return root;
}

/**
 * Run the kit's wizard. `input` is piped to stdin (a piped run gets the
 * numbered menus; EOF answers every later question with its default).
 * @param {string} root
 * @param {string[]} args
 * @param {{ input?: string }} [opts]
 */
function runWizard(root, args, { input } = {}) {
  const home = mkdtempSync(join(tmpdir(), "extstart-home-"));
  try {
    const result = spawnSync(process.execPath, [join(root, "tooling/create/index.js"), ...args], {
      cwd: root,
      encoding: "utf8",
      input: input ?? "",
      env: { PATH: home, HOME: home, NO_COLOR: "1" },
    });
    return {
      status: result.status,
      stdout: result.stdout,
      stderr: result.stderr,
      out: `${result.stdout}${result.stderr}`,
    };
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

const read = (root, path) => readFileSync(join(root, path), "utf8");

test("a plan that cannot apply writes nothing, not even the files before the failure", () => {
  const root = makeKit({
    // Listed after background/index.ts, so a strip-as-you-go run has
    // already rewritten index.ts when this block fails.
    "apps/extension/modules/uninstall-feedback/module.json": manifest({
      id: "uninstall-feedback",
      title: "Uninstall survey",
      description: "A survey page on uninstall.",
      files: ["apps/extension/entrypoints/background/uninstall.ts", "apps/extension/modules/uninstall-feedback/**"],
      wiring: ["apps/extension/entrypoints/background/index.ts", "apps/extension/components/Broken.tsx"],
    }),
    "apps/extension/components/Broken.tsx": "// module:uninstall-feedback:start\nexport const x = 1;\n",
  });
  try {
    const before = read(root, "apps/extension/entrypoints/background/index.ts");
    const run = runWizard(root, ["--yes", "--keep", "billing,paywall,sidepanel,site", "--skip-verify"]);
    assert.equal(run.status, 1, run.out);
    assert.match(run.out, /module:uninstall-feedback:end.*Broken\.tsx/);
    assert.equal(read(root, "apps/extension/entrypoints/background/index.ts"), before);
    assert.ok(existsSync(join(root, "apps/extension/entrypoints/background/uninstall.ts")), "no file deleted");
    assert.ok(!existsSync(join(root, "apps/extension/.env")), "no .env scaffolded");

    const dry = runWizard(root, ["--yes", "--keep", "billing,paywall,sidepanel,site", "--dry-run"]);
    assert.equal(dry.status, 1, "a dry run runs the same planning and reports the same failure");
    assert.match(dry.out, /module:uninstall-feedback:end.*Broken\.tsx/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a headless run prunes, strips the markers, and scaffolds .env", () => {
  const root = makeKit();
  try {
    const run = runWizard(root, ["--yes", "--keep", "billing,paywall,site", "--skip-verify"]);
    assert.equal(run.status, 0, run.out);
    assert.equal(
      read(root, "apps/extension/entrypoints/background/index.ts"),
      "import './prices';\nimport './paywall';\n",
    );
    assert.ok(!existsSync(join(root, "apps/extension/entrypoints/background/uninstall.ts")));
    assert.ok(!existsSync(join(root, "apps/extension/entrypoints/sidepanel")));
    assert.match(read(root, "apps/extension/wxt.config.ts"), /permissions: \['storage', 'alarms'\]/);
    assert.ok(existsSync(join(root, "apps/extension/.env")));
    assert.ok(existsSync(join(root, "apps/extension/extension-public-key.txt")));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a re-run keeps the modules an earlier run left without markers, and prunes the rest", () => {
  const root = makeKit();
  try {
    const first = runWizard(root, ["--yes", "--keep", "all", "--skip-verify"]);
    assert.equal(first.status, 0, first.out);
    const index = read(root, "apps/extension/entrypoints/background/index.ts");
    assert.doesNotMatch(index, /module:/, "the first run strips every marker");

    const again = runWizard(root, ["--yes", "--keep", "none", "--skip-verify"]);
    assert.equal(again.status, 0, again.out);
    assert.match(again.out, /kept: billing, paywall, sidepanel, uninstall-feedback\b/);
    assert.equal(read(root, "apps/extension/entrypoints/background/index.ts"), index, "the imports stay");
    for (const file of ["uninstall.ts", "prices.ts", "paywall.ts"])
      assert.ok(
        existsSync(join(root, "apps/extension/entrypoints/background", file)),
        `${file} is still imported, so it stays`,
      );
    assert.ok(existsSync(join(root, "apps/extension/entrypoints/sidepanel/main.tsx")));
    assert.ok(!existsSync(join(root, "apps/site")), "a module with no wiring still prunes");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a re-run defaults every answer to the clone's and rewrites nothing on Enter", () => {
  const root = makeKit();
  try {
    const first = runWizard(root, [
      "--yes",
      "--keep",
      "all",
      "--palette",
      "blue",
      "--billing-model",
      "credits-only",
      "--recipe",
      "daily-limit",
      "--sign-in",
      "first-screen",
      "--payments",
      "polar",
      "--skip-verify",
    ]);
    assert.equal(first.status, 0, first.out);
    // The buyer names the plans; the lookup keys still say credits-only.
    const renamed = read(root, "apps/extension/site.config.ts")
      .replace('"Credit Pack XL"', '"Big pack"')
      .replace('"Credit Pack"', '"Starter pack"');
    writeFileSync(join(root, "apps/extension/site.config.ts"), renamed);
    const files = [
      "apps/extension/site.config.ts",
      "apps/extension/paywall.config.ts",
      "apps/extension/assets/tailwind.css",
      "backend/functions/.env.example",
    ];
    const before = files.map((f) => read(root, f));

    const again = runWizard(root, ["--skip-verify"]); // piped, every question answered by EOF: its default
    assert.equal(again.status, 0, again.out);
    assert.match(again.stdout, /firebase CLI not found/, "hermetic: no real firebase CLI is reachable");
    for (const [question, answer] of [
      ["Color palette", "blue"],
      ["Modules", "everything"],
      ["Sign-in", "first-screen"],
      ["Billing model", "credits-only"],
      ["Payment provider", "polar"],
      ["Paywall recipe", "daily-limit"],
    ]) {
      const menu = again.stdout.slice(again.stdout.indexOf(question));
      assert.match(
        menu.slice(0, menu.indexOf("Choose")),
        new RegExp(`\\* \\d\\. ${answer}`),
        `${question} defaults to ${answer}`,
      );
    }
    assert.deepEqual(
      files.map((f) => read(root, f)),
      before,
      "nothing rewritten",
    );
    assert.match(read(root, "apps/extension/site.config.ts"), /name: "Starter pack"/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a hand-edited paywall config and plans are offered as-is, and as-is keeps them", () => {
  const root = makeKit({
    "apps/extension/paywall.config.ts": KIT["apps/extension/paywall.config.ts"].replace(
      '{ free: 10, per: "ever" }',
      '{ free: 25, per: "ever" }',
    ),
    "apps/extension/site.config.ts": KIT["apps/extension/site.config.ts"].replace(
      "premium_yearly",
      "premium_quarterly",
    ),
  });
  try {
    const before = ["apps/extension/paywall.config.ts", "apps/extension/site.config.ts"].map((f) => read(root, f));
    const run = runWizard(root, ["--keep", "all", "--skip-verify"]);
    assert.equal(run.status, 0, run.out);
    assert.match(run.stdout, /\* 1\. as-is\b.*site\.config\.ts/);
    assert.match(run.stdout, /\* 1\. as-is\b.*paywall\.config\.ts/);
    assert.deepEqual(
      ["apps/extension/paywall.config.ts", "apps/extension/site.config.ts"].map((f) => read(root, f)),
      before,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a clone that pruned billing earlier is not asked about billing or providers", () => {
  const root = makeKit();
  try {
    const first = runWizard(root, ["--yes", "--keep", "site", "--skip-verify"]);
    assert.equal(first.status, 0, first.out);
    assert.ok(!existsSync(join(root, "packages/core-billing/module.json")));
    const again = runWizard(root, ["--skip-verify"]);
    assert.equal(again.status, 0, again.out);
    assert.doesNotMatch(again.stdout, /Billing model|Payment provider|Paywall recipe/);
    assert.doesNotMatch(again.stdout, /--payments-setup/, "no payments step to offer");
    assert.match(again.stdout, /BILLING_DISABLED=true/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a Supabase run drops the Firebase-only modules instead of keeping both stacks", () => {
  const root = makeKit();
  try {
    const run = runWizard(root, ["--yes", "--backend", "supabase", "--keep", "all", "--skip-verify"]);
    assert.equal(run.status, 0, run.out);
    assert.match(run.stdout, /uninstall-feedback \(needs backend-firebase\)/);
    assert.doesNotMatch(run.stdout, /keeping backend-firebase/);
    assert.ok(!existsSync(join(root, "backend/functions")), "the Firebase stack goes");
    assert.ok(!existsSync(join(root, "apps/extension/entrypoints/background/uninstall.ts")));
    assert.doesNotMatch(read(root, "apps/extension/entrypoints/background/index.ts"), /uninstall/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a Supabase run records the provider where the clone keeps it and says Supabase commands", () => {
  const root = makeKit();
  try {
    const run = runWizard(root, [
      "--yes",
      "--backend",
      "supabase",
      "--payments",
      "polar",
      "--keep",
      "billing,paywall,site",
      "--skip-verify",
    ]);
    assert.equal(run.status, 0, run.out);
    const template = read(root, "apps/extension/.env.example");
    assert.match(template, /^WXT_BACKEND=supabase$/m);
    assert.match(template, /^PAYMENT_PROVIDER=polar$/m);
    assert.match(read(root, "apps/extension/.env"), /^PAYMENT_PROVIDER=polar$/m, "the scaffolded .env carries it too");
    assert.match(run.stdout, /pnpm create extstart --payments-setup --payments polar\b/);
    // A re-run defaults to it, so Enter changes nothing.
    const again = runWizard(root, ["--skip-verify"]);
    assert.equal(again.status, 0, again.out);
    assert.match(again.stdout, /\* \d\. polar/);
    assert.equal(read(root, "apps/extension/.env.example"), template);

    const free = makeKit();
    try {
      const off = runWizard(free, ["--yes", "--backend", "supabase", "--keep", "site", "--skip-verify"]);
      assert.equal(off.status, 0, off.out);
      const next = off.stdout.slice(off.stdout.indexOf("\nNext"));
      assert.match(next, /cd backend && supabase secrets set BILLING_DISABLED=true/);
      // The test kit never installed: the checks and cloud steps wait, and Next starts with the install.
      assert.match(off.stdout, /node_modules is missing/);
      assert.match(next, /1\. pnpm install && pnpm format/);
      assert.doesNotMatch(next, /backend\/functions/, "no Firebase path on a Supabase clone");
    } finally {
      rmSync(free, { recursive: true, force: true });
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
