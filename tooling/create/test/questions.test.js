import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";

import { parseArgs } from "../lib/args.js";
import { applyBillingModel } from "../lib/monetization.js";
import { createOutput } from "../lib/output.js";
import { askQuestions } from "../lib/questions.js";
import { applyRecipe } from "../lib/recipes.js";

const SITE = `export const siteConfig = {
  name: "Acme",
  description: "Does things",
  supportEmail: "help@acme.test",
  auth: {
    signIn: "first-screen" as SignInPolicy,
  },
  pricing: {
    plans: [
      { lookupKey: "premium_monthly", name: "Monthly" },
      { lookupKey: "premium_yearly", name: "Annual" },
      { lookupKey: "premium_lifetime", name: "Lifetime" },
    ],
  },
};
`;
const PAYWALL = `export const paywallConfig = {
  features: {
    "your-free-action": { free: 10, per: "ever" }, // 10 free uses, then the wall
    "premium-demo": "pro", // Pro only: the wall appears on click
  },
  trial: false,
  prompt: false,
};
`;
const MODULES = [
  { id: "core-ext", removable: false },
  { id: "billing", wiring: ["src/index.ts"] },
  { id: "paywall", dependsOn: ["billing"], wiring: ["src/index.ts"] },
  { id: "sidepanel", wiring: ["src/index.ts"] },
  { id: "site" },
  { id: "backend-firebase" },
];

const CSS = (palette) => `@import "tailwindcss";\n@import "../../../packages/ui/palettes/${palette}.css";\n`;

/** A configured clone: the blue palette, credits-only plans, the credits recipe, polar, sign-in first. */
function clone({ markers = false, palette = "blue" } = {}) {
  const root = mkdtempSync(join(tmpdir(), "extstart-questions-"));
  const files = {
    "apps/extension/site.config.ts": applyBillingModel(SITE, "credits-only").output,
    "apps/extension/paywall.config.ts": applyRecipe(PAYWALL, "credits").output,
    "backend/functions/.env.example": "PAYMENT_PROVIDER=polar\n",
    "apps/extension/assets/tailwind.css": CSS(palette),
    "packages/ui/palettes/blue.css": "@theme {}\n",
    "packages/ui/palettes/mono.css": "@theme {}\n",
    "src/index.ts": markers
      ? "import './billing'; // module:billing\nimport './paywall'; // module:paywall\nimport './sidepanel'; // module:sidepanel\n"
      : "import './billing';\n",
  };
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  return root;
}

/** Every question answered with its default; the defaults are recorded. */
function defaultsPrompter() {
  const defaults = {};
  return {
    defaults,
    ask: async (q, fallback) => fallback ?? "",
    confirm: async (_q, fallback) => fallback,
    select: async (q, _choices, fallback) => {
      defaults[q.trim()] = fallback;
      return fallback;
    },
  };
}

const quiet = () => {};
const preflights = {
  firebase: async () => ({ installed: false, version: null, email: null }),
  supabase: () => ({ found: false, source: null }),
};

test("askQuestions: a new model brings its recipe, flags answer without asking, markers make modules prunable", async () => {
  const root = clone({ markers: true });
  try {
    const lines = [];
    const args = parseArgs([
      "--yes",
      "--billing-model",
      "subscription",
      "--payments",
      "stripe",
      "--keep",
      "billing,paywall",
    ]);
    const answers = await askQuestions(root, {
      args,
      prompter: null,
      modules: MODULES,
      out: createOutput((l = "") => lines.push(l)),
      preflights,
    });
    assert.equal(answers.billingModel, "subscription");
    assert.equal(answers.recipe, "freemium", "the subscription model's recipe, since the model changed");
    assert.equal(answers.provider, "stripe");
    assert.equal(answers.providerChanged, true);
    assert.deepEqual(answers.selection.drop.sort(), ["sidepanel", "site"]);
    assert.ok(lines.some((l) => l.includes("backend") && l.includes("firebase")));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("askQuestions: a kit that ships both stacks is fresh, with or without the seller-internal modules", async () => {
  // The buyer repository is the kit minus its seller-internal modules: a
  // clone of it gets a fresh kit's defaults, not a configured clone's.
  const root = clone({ markers: true });
  try {
    for (const internal of [[{ id: "web", internal: true }], []]) {
      const prompter = defaultsPrompter();
      const answers = await askQuestions(root, {
        args: parseArgs([]),
        prompter,
        modules: [...MODULES, { id: "backend-supabase" }, ...internal],
        out: createOutput(quiet),
        preflights,
      });
      assert.equal(prompter.defaults.Modules, "minimal", `internal modules: ${internal.length}`);
      assert.ok(answers.selection.drop.includes("backend-supabase"), "the unchosen stack goes");
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("askQuestions: the palette flag answers without asking, and names only the palettes the clone has", async () => {
  const root = clone();
  try {
    const ask = (argv) =>
      askQuestions(root, {
        args: parseArgs(argv),
        prompter: null,
        modules: MODULES,
        out: createOutput(quiet),
        preflights,
      });
    assert.equal((await ask(["--yes", "--palette", "mono"])).palette, "mono");
    assert.equal(
      (await ask(["--yes", "--palette", "blue"])).palette,
      "blue",
      "an explicit --palette applies even when the clone has it",
    );
    await assert.rejects(ask(["--yes", "--palette", "teal"]), /"teal".*blue, mono/, "teal.css is not in this clone");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("askQuestions: a buyer's own palette file is offered after the kit's, and a missing one is kept as it is", async () => {
  const own = clone({ palette: "acme" });
  try {
    const before = defaultsPrompter();
    await askQuestions(own, {
      args: parseArgs([]),
      prompter: before,
      modules: MODULES,
      out: createOutput(quiet),
      preflights,
    });
    assert.equal(before.defaults["Color palette"], "as-is", "acme.css does not exist yet");

    writeFileSync(join(own, "packages/ui/palettes/acme.css"), "@theme {}\n");
    /** @type {string[]} */
    let offered = [];
    const prompter = {
      ...defaultsPrompter(),
      select: async (q, choices, fallback) => {
        if (q.trim() === "Color palette") offered = choices.map((choice) => choice.name);
        return fallback;
      },
    };
    const answers = await askQuestions(own, {
      args: parseArgs([]),
      prompter,
      modules: MODULES,
      out: createOutput(quiet),
      preflights,
    });
    assert.deepEqual(offered, ["blue", "mono", "acme"]);
    assert.equal(answers.palette, null, "Enter keeps acme");
  } finally {
    rmSync(own, { recursive: true, force: true });
  }
});
