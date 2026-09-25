import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { test } from "node:test";

import { commitApply, createDraft, planApply, planPrune, stripOrphanedHeader } from "../lib/apply.js";

const SITE = `export const siteConfig = {
  name: "ExtensionStart",
  description: "Browser extension built with ExtensionStart",
  supportEmail: "support@extensionstart.com",
  urls: {
    docs: "https://extensionstart.com/docs",
    privacy: "https://extensionstart.com/privacy",
    storeListing: "", // module:uninstall-feedback
    welcome: "",
  },
  auth: {
    signIn: "when-needed" as SignInPolicy,
  },
  store: {
    paidDisclosure: "", // module:paywall
  },
};
`;

/** A tree with the files the apply phase edits by name. */
function fixture(files = {}) {
  const root = mkdtempSync(join(tmpdir(), "extstart-apply-"));
  const all = {
    "pnpm-workspace.yaml":
      'packages:\n  - "apps/*"\n  - "packages/*"\n  # a comment\n\nonlyBuiltDependencies:\n  - esbuild\n',
    "apps/extension/package.json": JSON.stringify({ name: "ext", dependencies: { a: "1", gone: "1" } }, null, 2) + "\n",
    "apps/extension/wxt.config.ts": "permissions: ['storage', 'alarms'],\n",
    "apps/extension/.env.example": "# Stack\nWXT_BACKEND=firebase\n\n# Billing\nWXT_PREMIUM=true\n",
    "apps/extension/site.config.ts": SITE,
    "apps/extension/entrypoints/background/index.ts":
      "import './paywall'; // module:paywall\nimport './uninstall'; // module:uninstall-feedback\n",
    "apps/extension/extension-public-key.txt": "",
    ...files,
  };
  for (const [path, content] of Object.entries(all)) {
    if (content === null) continue;
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  return root;
}

/** Every file under root with its content, for "nothing changed" checks. */
function snapshot(root, paths) {
  return Object.fromEntries(
    paths.map((p) => [p, existsSync(join(root, p)) ? readFileSync(join(root, p), "utf8") : null]),
  );
}

const input = (root, extra = {}) => ({
  dropIds: ["uninstall-feedback"],
  plan: {
    deletions: [],
    wiringFiles: [
      join(root, "apps/extension/entrypoints/background/index.ts"),
      join(root, "apps/extension/site.config.ts"),
    ],
    depRemovals: [],
    permissionRemovals: [],
    envRemovals: [],
  },
  backend: "firebase",
  brand: null,
  palette: null,
  signIn: null,
  billingModel: null,
  recipe: null,
  provider: null,
  keepMarkers: false,
  ...extra,
});

test("planApply computes every write and touches nothing; commitApply writes them", () => {
  const root = fixture({ "apps/extension/extension-public-key.txt": null });
  try {
    const paths = [
      "apps/extension/entrypoints/background/index.ts",
      "apps/extension/site.config.ts",
      "apps/extension/.env",
      "apps/extension/extension-public-key.txt",
    ];
    const before = snapshot(root, paths);
    const changes = planApply(root, input(root, { brand: { name: "Acme", description: "Does things" } }));
    assert.deepEqual(snapshot(root, paths), before, "planning writes nothing");
    const byPath = Object.fromEntries(changes.writes.map((w) => [w.path.slice(root.length + 1), w]));
    assert.equal(
      byPath["apps/extension/entrypoints/background/index.ts"].content,
      "import './paywall';\n",
      "dropped line gone, kept marker comment stripped",
    );
    assert.equal(byPath["apps/extension/.env"].reason, "new");
    assert.ok(byPath["apps/extension/extension-public-key.txt"], "a new key is part of the plan");
    commitApply(root, changes);
    assert.equal(
      readFileSync(join(root, "apps/extension/entrypoints/background/index.ts"), "utf8"),
      "import './paywall';\n",
    );
    assert.ok(existsSync(join(root, "apps/extension/.env")));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("planApply: transforms of one file chain; site.config.ts keeps the wiring strip and gets the brand", () => {
  const root = fixture();
  try {
    const { writes } = planApply(
      root,
      input(root, { brand: { name: "Acme", description: "Does things" }, signIn: "first-screen" }),
    );
    const site = writes.find((w) => w.path.endsWith("site.config.ts"));
    assert.ok(site);
    assert.equal(site.reason, "wiring markers", "the first reason a file was touched is the one printed");
    assert.doesNotMatch(site.content, /storeListing/, "the dropped module's line is gone");
    assert.match(site.content, /name: "Acme",/);
    assert.match(site.content, /signIn: "first-screen" as SignInPolicy,/);
    assert.match(site.content, /paidDisclosure: "",\n/, "the kept module's marker comment is stripped");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("planApply: a recipe on renamed features warns that only trial and prompt changed", () => {
  const config = (free, pro) =>
    `export const paywallConfig = {\n  features: {\n    "${free}": { free: 10, per: "ever" },\n    "${pro}": "pro",\n  },\n  trial: false,\n  prompt: false,\n};\n`;
  const warnings = (/** @type {string} */ paywall) => {
    const root = fixture({
      "apps/extension/paywall.config.ts": paywall,
      "apps/extension/extension-public-key.txt": null,
    });
    try {
      return planApply(root, input(root, { recipe: "free-trial" }))
        .notes.filter((note) => note.level === "warn")
        .map((note) => note.text);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  };
  assert.deepEqual(warnings(config("your-free-action", "premium-demo")), []);
  const [warning, ...rest] = warnings(config("summarize", "export-pdf"));
  assert.equal(rest.length, 0);
  assert.match(warning, /free-trial/);
  assert.match(warning, /"your-free-action"/);
  assert.match(warning, /"premium-demo"/);
});

test("planApply: the sweep leaves a nested checkout (a submodule under apps/) alone", () => {
  const root = fixture({
    "apps/vendored/.git": "gitdir: ../../.git/modules/vendored\n",
    "apps/vendored/src/index.ts": "import './paywall'; // module:paywall\n",
  });
  try {
    const written = planApply(root, input(root)).writes.map((w) => w.path.slice(root.length + 1));
    assert.ok(written.includes("apps/extension/entrypoints/background/index.ts"), "the clone's own markers go");
    assert.ok(!written.some((path) => path.startsWith("apps/vendored/")), "nothing inside the nested checkout");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("planApply: a transform that cannot apply throws before anything is written", () => {
  const root = fixture({
    "apps/extension/components/Broken.tsx": "// module:uninstall-feedback:start\nconst x = 1;\n",
  });
  try {
    const paths = [
      "apps/extension/entrypoints/background/index.ts",
      "apps/extension/components/Broken.tsx",
      "apps/extension/site.config.ts",
    ];
    const before = snapshot(root, paths);
    const bad = input(root);
    bad.plan.wiringFiles.push(join(root, "apps/extension/components/Broken.tsx"));
    assert.throws(
      () => planApply(root, bad),
      /"module:uninstall-feedback:end".*apps\/extension\/components\/Broken\.tsx/,
    );
    assert.deepEqual(snapshot(root, paths), before);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("planApply: deleted paths are neither read nor written; the env template is left alone without removals", () => {
  const root = fixture({ "apps/site/src/site.ts": 'export const siteConfig = {\n  name: "My Extension",\n};\n' });
  try {
    const site = join(root, "apps/site");
    const { writes, deletions } = planApply(
      root,
      input(root, {
        brand: { name: "Acme", description: "d" },
        plan: { ...input(root).plan, deletions: [{ path: site, isDir: true }] },
      }),
    );
    assert.deepEqual(deletions, [{ path: site, isDir: true }]);
    assert.ok(!writes.some((w) => w.path.startsWith(site)), "the dropped site template gets no branding");
    assert.ok(!writes.some((w) => w.path.endsWith(".env.example")));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("planApply: a palette rewrites both imports and the marked colors; dropped files are skipped", () => {
  const css = (palette) => `@import "tailwindcss";\n@import "../../../packages/ui/palettes/${palette}.css";\n`;
  const siteCss = (palette) => `@import "tailwindcss";\n@import "../../../../packages/ui/palettes/${palette}.css";\n`;
  const page = (color) => `:root { --eyebrow: ${color}; /* palette: accent-800 */ }\n`;
  const root = fixture({
    "apps/extension/assets/tailwind.css": css("ember"),
    "apps/site/src/styles/global.css": siteCss("ember"),
    "packages/ui/palettes/teal.css": "@theme {\n  --color-accent-800: oklch(43.7% 0.078 188.216);\n}\n",
    "backend/firebase-hosting/public/page.css": page("#dd2c00"),
  });
  try {
    const changes = planApply(root, input(root, { palette: "teal" }));
    const content = (file) => changes.writes.find((w) => w.path === join(root, file))?.content;
    assert.equal(content("apps/extension/assets/tailwind.css"), css("teal"));
    assert.equal(content("apps/site/src/styles/global.css"), siteCss("teal"));
    assert.equal(content("backend/firebase-hosting/public/page.css"), page("oklch(43.7% 0.078 188.216)"));
    assert.ok(changes.notes.some((n) => n.text.includes("teal") && n.text.includes("page.css")));

    const site = join(root, "apps/site");
    const dropped = planApply(
      root,
      input(root, { palette: "teal", plan: { ...input(root).plan, deletions: [{ path: site, isDir: true }] } }),
    );
    assert.ok(dropped.writes.some((w) => w.path.endsWith("tailwind.css")));
    assert.ok(!dropped.writes.some((w) => w.path.startsWith(site)));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("planApply: a stylesheet without the palette import stops the plan, naming the file", () => {
  const root = fixture({ "apps/extension/assets/tailwind.css": '@import "tailwindcss";\n' });
  try {
    assert.throws(() => planApply(root, input(root, { palette: "blue" })), /apps\/extension\/assets\/tailwind\.css/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("planApply: a new name brands the site template; its URL and the extension's links stay for the Firebase step", () => {
  const root = fixture({
    "apps/site/src/site.ts":
      'export const siteConfig = {\n  name: "My Extension",\n  url: "https://example.com",\n};\n',
  });
  try {
    const { writes } = planApply(root, input(root, { brand: { name: "Acme", description: "Does things" } }));
    const config = writes.find((w) => w.path.endsWith("site.config.ts"))?.content ?? "";
    assert.match(config, /name: "Acme"/);
    assert.match(config, /docs: "https:\/\/extensionstart\.com\/docs"/);
    assert.match(config, /supportEmail: "support@extensionstart\.com"/);
    const site = writes.find((w) => w.path.endsWith("site.ts"))?.content ?? "";
    assert.match(site, /name: "Acme"/);
    assert.match(site, /url: "https:\/\/example\.com"/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("createDraft: reads see pending writes, a deleted path reads as missing, deleting and editing one path is an error", () => {
  const root = fixture();
  try {
    const gone = join(root, "apps/extension/wxt.config.ts");
    const draft = createDraft([{ path: gone, isDir: false }]);
    const pkg = join(root, "apps/extension/package.json");
    assert.equal(draft.write(pkg, "{}\n", "dependencies"), true);
    assert.equal(draft.read(pkg), "{}\n");
    assert.equal(draft.write(pkg, "{}\n", "other"), false, "same content: nothing new");
    assert.equal(draft.read(gone), null);
    assert.equal(draft.exists(gone), false);
    assert.throws(() => draft.write(gone, "x", "permissions"), /both deletes and edits/);
    assert.deepEqual(
      draft.writes().map((w) => w.reason),
      ["dependencies"],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("commitApply: a failure after the first write is reported as partial", () => {
  const root = fixture();
  try {
    const first = join(root, "apps/extension/package.json");
    const impossible = join(root, "no/such/dir/file.txt");
    assert.throws(
      () =>
        commitApply(root, {
          writes: [
            { path: first, content: "{}\n", reason: "x" },
            { path: impossible, content: "", reason: "x" },
          ],
          deletions: [],
        }),
      (error) => /** @type {{ partial?: boolean }} */ (error).partial === true,
    );
    assert.throws(
      () => commitApply(root, { writes: [{ path: impossible, content: "", reason: "x" }], deletions: [] }),
      (error) => /** @type {{ partial?: boolean }} */ (error).partial === false,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

const GENERATED = `// GENERATED by backend/supabase/scripts/sync-core.mjs — do not edit.
// Source of truth: backend/functions/src/billing/types.ts (CI fails on drift).

/** The BillingAdapter contract. */
export interface BillingAdapter {}
`;

test("stripOrphanedHeader: a copy whose generator is gone loses the do-not-edit header; otherwise it keeps it", () => {
  const gone = (generator) => generator === "backend/supabase/scripts/sync-core.mjs";
  assert.equal(
    stripOrphanedHeader(GENERATED, gone),
    "/** The BillingAdapter contract. */\nexport interface BillingAdapter {}\n",
  );
  assert.equal(
    stripOrphanedHeader(GENERATED, () => false),
    GENERATED,
  );
  assert.equal(stripOrphanedHeader("// plain source\n", gone), "// plain source\n");
});

test("planApply: deleting a generator frees its copies (headers stripped, even with --keep-markers); commitApply removes emptied folders", () => {
  const root = fixture({
    "backend/supabase/scripts/sync-core.mjs": "// the generator\n",
    "backend/supabase/functions/api/core/types.ts": GENERATED,
    "backend/supabase/functions/api/index.ts": 'import "./core/types.ts";\n',
  });
  try {
    const generator = join(root, "backend/supabase/scripts/sync-core.mjs");
    const changes = planApply(
      root,
      input(root, { keepMarkers: true, plan: { ...input(root).plan, deletions: [{ path: generator, isDir: false }] } }),
    );
    const copy = changes.writes.find((w) => w.path.endsWith("core/types.ts"));
    assert.ok(copy);
    assert.equal(copy.reason, "generated header");
    assert.match(copy.content, /^\/\*\* The BillingAdapter contract/);
    commitApply(root, changes);
    assert.ok(!existsSync(join(root, "backend/supabase/scripts")), "the emptied scripts/ folder goes too");
    assert.ok(existsSync(join(root, "backend/supabase/functions/api/index.ts")));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("planApply: a dropped stack's SDK leaves every workspace package, and so do the exports of its deleted files", () => {
  const billing = {
    name: "@x/core-billing",
    exports: { ".": "./src/index.ts", "./firestore": "./src/firestore.ts" },
    peerDependencies: { firebase: ">=10", react: ">=18" },
    peerDependenciesMeta: { firebase: { optional: true } },
    devDependencies: { firebase: "^12", vitest: "^4" },
  };
  const root = fixture({
    "packages/core-billing/package.json": JSON.stringify(billing, null, 2) + "\n",
    "packages/core-billing/src/firestore.ts": "export {};\n",
    "packages/core-ext/package.json": '{\n  "name": "@x/core-ext"\n}\n',
    "tooling/other/package.json": '{\n  "dependencies": { "firebase": "^12" }\n}\n',
  });
  try {
    const gone = join(root, "packages/core-billing/src/firestore.ts");
    const plan = { ...input(root).plan, deletions: [{ path: gone, isDir: false }], depRemovals: ["firebase", "gone"] };
    const { writes } = planApply(root, input(root, { plan }));
    const written = (file) => writes.find((w) => w.path === join(root, file))?.content;
    assert.deepEqual(JSON.parse(written("packages/core-billing/package.json") ?? "{}"), {
      name: "@x/core-billing",
      exports: { ".": "./src/index.ts" },
      peerDependencies: { react: ">=18" },
      peerDependenciesMeta: {},
      devDependencies: { vitest: "^4" },
    });
    assert.doesNotMatch(written("apps/extension/package.json") ?? "", /"gone"/);
    assert.equal(written("packages/core-ext/package.json"), undefined, "nothing to drop: untouched");
    assert.equal(written("tooling/other/package.json"), undefined, "not a workspace package");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("planPrune: the dropped modules' part alone, every other marker kept, none of the buyer's answers", () => {
  const root = fixture({ "apps/extension/extension-public-key.txt": null });
  try {
    const plan = {
      ...input(root).plan,
      depRemovals: ["gone"],
      permissionRemovals: ["alarms"],
      envRemovals: ["WXT_PREMIUM"],
    };
    const changes = planPrune(root, { dropIds: ["uninstall-feedback"], plan });
    const written = Object.fromEntries(
      changes.writes.map((w) => [relative(root, w.path).split("\\").join("/"), w.content]),
    );
    assert.deepEqual(Object.keys(written).sort(), [
      "apps/extension/.env.example",
      "apps/extension/entrypoints/background/index.ts",
      "apps/extension/package.json",
      "apps/extension/site.config.ts",
      "apps/extension/wxt.config.ts",
    ]);
    assert.equal(written["apps/extension/entrypoints/background/index.ts"], "import './paywall'; // module:paywall\n");
    assert.match(written["apps/extension/site.config.ts"], /paidDisclosure: "", \/\/ module:paywall/);
    assert.doesNotMatch(written["apps/extension/site.config.ts"], /storeListing/);
    assert.match(written["apps/extension/site.config.ts"], /name: "ExtensionStart"/, "no brand, links or plans");
    assert.equal(written["apps/extension/.env.example"], "# Stack\nWXT_BACKEND=firebase\n");
    assert.doesNotMatch(written["apps/extension/package.json"], /"gone"/);
    assert.equal(written["apps/extension/wxt.config.ts"], "permissions: ['storage'],\n");
    assert.ok(!existsSync(join(root, "apps/extension/.env")), "planning writes nothing, and no .env is planned");
    assert.ok(!existsSync(join(root, "apps/extension/extension-public-key.txt")), "no extension key either");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
