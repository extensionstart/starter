# create-extstart

The setup wizard for [ExtensionStart](https://extensionstart.com), a free, open-source (MIT) Chrome extension starter kit with sign-in, payments, a store-safe paywall and a backend you own. The template runs on WXT, React and TypeScript, and builds for Chrome, Edge and Firefox.

```bash
pnpm create extstart my-extension
```

That copies the [starter](https://github.com/extensionstart/starter) into `my-extension` with git (the remote is named `upstream`, so you add your own `origin`), installs it, and runs the wizard that ships inside it. It downloads no templates: you get the full repository, and the wizard configures it in place. Inside a clone you already have, `pnpm create extstart` configures that clone. Either way the published wizard hands over to the clone's own copy (`tooling/create`), so the questions always match the version you cloned. It needs Node 22.13 or newer, git and pnpm, and has no runtime dependencies.

It asks for the name, the color palette, the backend stack, the side panel, sign-in, the billing model (or free), the payment provider and the paywall recipe. Then it computes the whole plan before it writes anything, applies it (`git diff` reviews, `git checkout .` undoes), checks that the tree typechecks, and offers the Firebase or Supabase project step and the payments step. On a clone it has already configured, every question defaults to what the clone says now, so Enter changes nothing.

The cloud steps also run alone, any time, and are safe to rerun:

```bash
pnpm create extstart --firebase        # project, config, Firestore, website, console checklist
pnpm create extstart --supabase        # project, keys, schema, Edge Function, auth settings
pnpm create extstart --payments-setup  # provider key, products, webhook, deploy or secrets
```

A new release of the kit comes into your project as one commit, with only what it changes for your answers ([updates guide](https://extensionstart.com/docs/guides/updates/)):

```bash
pnpm create extstart --update
```

Headless runs (CI, prune audits) take flags; `--dry-run` prints the prune plan and changes nothing:

```bash
pnpm create extstart --yes --name "My Ext" --side-panel no --recipe free-trial
pnpm create extstart --dry-run --billing-model free --side-panel no
```

Pruning follows the `module.json` manifests and the `module:<id>` wiring markers ([module system guide](https://extensionstart.com/docs/guides/modules/)). The wizard refuses a dirty git tree (`--force` overrides; the cloud steps are exempt, they write only config files) and never touches files outside the repo.

Every option: [CLI reference](https://extensionstart.com/docs/reference/cli/). The whole run: [wizard guide](https://extensionstart.com/docs/getting-started/wizard/).
