import test from "node:test";
import assert from "node:assert/strict";
import {
  hasMarker,
  pruneEnvExample,
  prunePackageJson,
  removePermissions,
  stripAllMarkers,
  stripMarkers,
} from "../lib/prune.js";

test("hasMarker: boundary-checked (gate never matches gate-x)", () => {
  assert.equal(hasMarker("import x from 'y'; // module:gate", "gate"), true);
  assert.equal(hasMarker("// module:gate-extra", "gate"), false);
  assert.equal(hasMarker("// module:gate:start", "gate"), true);
  assert.equal(hasMarker("plain line", "gate"), false);
});

test("stripMarkers: removes line markers only for dropped ids", () => {
  const src = [
    "import a from 'a';",
    "import b from 'b'; // module:billing",
    "import c from 'c'; // module:gate",
    "<Foo /> {/* module:billing */}",
  ].join("\n");
  const { output, removed } = stripMarkers(src, ["billing"]);
  assert.equal(output, ["import a from 'a';", "import c from 'c'; // module:gate"].join("\n"));
  assert.equal(removed, 2);
});

test("stripMarkers: removes whole blocks inclusive of markers", () => {
  const src = ["keep1", "// module:gate:start", "dropped", "dropped2", "// module:gate:end", "keep2"].join("\n");
  const { output } = stripMarkers(src, ["gate"]);
  assert.equal(output, "keep1\nkeep2");
});

test("stripMarkers: nested blocks of different modules", () => {
  const src = [
    "// module:content-demo:start",
    "outer",
    "// module:gate:start",
    "inner",
    "// module:gate:end",
    "outer2",
    "// module:content-demo:end",
    "keep",
  ].join("\n");
  // Dropping only the inner module keeps the outer block.
  assert.equal(
    stripMarkers(src, ["gate"]).output,
    ["// module:content-demo:start", "outer", "outer2", "// module:content-demo:end", "keep"].join("\n"),
  );
  // Dropping the outer module consumes the inner markers too.
  assert.equal(stripMarkers(src, ["content-demo"]).output, "keep");
  assert.equal(stripMarkers(src, ["content-demo", "gate"]).output, "keep");
});

test("stripMarkers: unterminated block throws", () => {
  assert.throws(() => stripMarkers("// module:gate:start\nx", ["gate"]), /Unterminated/);
});

test("stripAllMarkers: strips line-marker comments but keeps the code", () => {
  const src = [
    "import a from 'a';",
    "import b from 'b'; // module:billing",
    "<Foo /> {/* module:gate */}",
    "const ui = // module:content-demo — pruned builds don't keep the handle",
  ].join("\n");
  const { output, removed } = stripAllMarkers(src);
  assert.equal(output, ["import a from 'a';", "import b from 'b';", "<Foo />", "const ui ="].join("\n"));
  assert.equal(removed, 3);
});

test("stripAllMarkers: removes standalone marker lines and block bounds, keeps block contents", () => {
  const src = [
    "keep1",
    "// module:gate:start",
    "kept code",
    "// module:gate:end",
    "{/* module:billing:start */}",
    "<Kept />",
    "{/* module:billing:end */}",
    "keep2",
  ].join("\n");
  assert.equal(stripAllMarkers(src).output, ["keep1", "kept code", "<Kept />", "keep2"].join("\n"));
});

test("stripAllMarkers: CSS and HTML comment markers", () => {
  const css = '@source "../../../packages/gate/src"; /* module:gate */\nbody { color: red; }';
  assert.equal(stripAllMarkers(css).output, '@source "../../../packages/gate/src";\nbody { color: red; }');
  const html = "<div>\n  <!-- module:broadcasts -->\n  <span>hi</span> <!-- module:gate -->\n</div>";
  assert.equal(stripAllMarkers(html).output, "<div>\n  <span>hi</span>\n</div>");
});

test("stripAllMarkers: leaves non-comment marker-like text alone", () => {
  const src = [
    "const token = `module:${id}:start`;", // template literal, not a comment
    "// line marker:  any line containing `module:<id>` is removed", // grammar doc: <id> is not a [-\\w]+ literal
    'const url = "https://x.test/module"; // not a marker',
  ].join("\n");
  const { output, removed } = stripAllMarkers(src);
  assert.equal(output, src);
  assert.equal(removed, 0);
});

test("stripAllMarkers: `#` markers (YAML, shell) only when the file type opts in", () => {
  const yml = [
    "      - run: pnpm typecheck",
    "      # module:backend-firebase:start",
    "      - run: pnpm --filter @extensionstart/functions check:parity",
    "      # module:backend-firebase:end",
    "          node tooling/create/index.js --firebase --yes --dry-run # module:backend-firebase",
  ].join("\n");
  const { output, removed } = stripAllMarkers(yml, { hashComments: true });
  assert.equal(
    output,
    [
      "      - run: pnpm typecheck",
      "      - run: pnpm --filter @extensionstart/functions check:parity",
      "          node tooling/create/index.js --firebase --yes --dry-run",
    ].join("\n"),
  );
  assert.equal(removed, 3);
  // Off by default: in CSS `#module:hover` is an id selector.
  const css = "#module:hover { color: red; }\n# module:gate";
  assert.equal(stripAllMarkers(css).output, css);
  // A `#` inside a word or a URL fragment is not a comment opener.
  const text = "url: https://x.test/page#module:gate";
  assert.equal(stripAllMarkers(text, { hashComments: true }).output, text);
});

test("stripAllMarkers: idempotent", () => {
  const src = "a; // module:billing\n// module:gate:start\nb;\n// module:gate:end\n";
  const once = stripAllMarkers(src).output;
  const twice = stripAllMarkers(once);
  assert.equal(twice.output, once);
  assert.equal(twice.removed, 0);
});

test("pruneEnvExample: drops a whole block when all its vars go", () => {
  const src = ["# Billing", "# more context", "WXT_PREMIUM=true", "", "# Auth", "WXT_CLIENT_ID= # TODO", ""].join("\n");
  const out = pruneEnvExample(src, ["WXT_PREMIUM"]);
  assert.equal(out, ["# Auth", "WXT_CLIENT_ID= # TODO", ""].join("\n"));
});

test("pruneEnvExample: commented-out #NAME= slots go with their module too", () => {
  const src = [
    "# Firebase web config overrides (optional — CI/e2e only).",
    "#WXT_FIREBASE_API_KEY=",
    "#WXT_FIREBASE_APP_ID=",
    "",
    "# Stack",
    "WXT_BACKEND=supabase",
    "#WXT_KEEP_ME=",
    "",
  ].join("\n");
  assert.equal(
    pruneEnvExample(src, ["WXT_FIREBASE_API_KEY", "WXT_FIREBASE_APP_ID"]),
    ["# Stack", "WXT_BACKEND=supabase", "#WXT_KEEP_ME=", ""].join("\n"),
  );
});

test("pruneEnvExample: keeps shared comments when only some vars go", () => {
  const src = ["# Config", "A=1", "B=2", ""].join("\n");
  assert.equal(pruneEnvExample(src, ["A"]), ["# Config", "B=2", ""].join("\n"));
});

test("removePermissions: strips the entry from every array position", () => {
  const src = "permissions: ['storage', 'alarms', 'tabs']\nother: ['alarms']\nlast: ['tabs', 'alarms']";
  const out = removePermissions(src, ["alarms"]);
  assert.equal(out, "permissions: ['storage', 'tabs']\nother: []\nlast: ['tabs']");
});

test("removePermissions: comments keep their prose; a line that held only the entry goes", () => {
  const src = [
    "    // 'alarms' is required by the paywall engine's usage-event flush",
    "    /* 'alarms' in a block comment */",
    "    permissions: [",
    "      'storage',",
    "      'alarms',",
    "      'identity',",
    "    ],",
  ].join("\n");
  assert.equal(
    removePermissions(src, ["alarms"]),
    [
      "    // 'alarms' is required by the paywall engine's usage-event flush",
      "    /* 'alarms' in a block comment */",
      "    permissions: [",
      "      'storage',",
      "      'identity',",
      "    ],",
    ].join("\n"),
  );
});

test("prunePackageJson: drops the names from every dependency section and the exports whose files are gone", () => {
  const pkg = {
    name: "@x/billing",
    exports: {
      ".": "./src/index.ts",
      "./firestore": "./src/firestore.ts",
      "./react": { types: "./src/react.d.ts", default: "./src/react.ts" },
    },
    dependencies: { a: "1", "@x/gate": "workspace:*" },
    devDependencies: { "@x/gate": "workspace:*", firebase: "^12" },
    peerDependencies: { firebase: ">=10" },
    peerDependenciesMeta: { firebase: { optional: true } },
  };
  const gone = new Set(["./src/firestore.ts", "./src/react.ts"]);
  const out = prunePackageJson(JSON.stringify(pkg), { names: ["@x/gate", "firebase"], isGone: (t) => gone.has(t) });
  assert.deepEqual(JSON.parse(out), {
    name: "@x/billing",
    exports: { ".": "./src/index.ts" },
    dependencies: { a: "1" },
    devDependencies: {},
    peerDependencies: {},
    peerDependenciesMeta: {},
  });
  // Nothing to drop: the source comes back as it was, escapes and all.
  const escaped = '{\n  "description": "a \\u2014 b",\n  "dependencies": { "a": "1" }\n}\n';
  assert.equal(prunePackageJson(escaped, { names: ["firebase"] }), escaped);
});
