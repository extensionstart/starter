# Contributing to ExtensionStart

Thanks for helping. Bug reports, fixes, docs corrections and showcase submissions are all welcome.

## Before you start

- **Questions and ideas** go to [Discussions](https://github.com/extensionstart/starter/discussions). For a larger change, start there or open an issue first, so we can agree on the approach before you write it.
- **Bugs** go to [Issues](https://github.com/extensionstart/starter/issues), with the steps to reproduce.
- **Security problems** go by email, never in an issue: see [SECURITY.md](SECURITY.md).

## How a pull request lands

This repository is published from ExtensionStart's source repository: every release arrives here as one commit, tagged `extensionstart-<version>`. So a pull request is not merged here directly. A change we take is applied to the source with you as co-author (a `Co-authored-by` trailer on the commit), ships in the next release, and the pull request is closed with a link to that release.

## Working on the starter

Contribute from a plain clone, without running the setup wizard in it: the wizard removes and rewrites files for one product, and a change has to work for every combination it offers.

```sh
git clone https://github.com/<you>/starter extensionstart-dev
cd extensionstart-dev
pnpm install
pnpm dev
```

Before you open the pull request, run what CI runs:

```sh
pnpm format
pnpm typecheck
pnpm lint
pnpm test
pnpm e2e   # when the change touches the extension
```

`AGENTS.md` has the rules every change follows: the architecture, the Manifest V3 pitfalls, the permission and security rules, and the paywall policy. A new manifest permission or `WXT_` variable belongs to a module (`module.json`), in the same change as the code that needs it.

## License

By contributing, you agree that your contribution is licensed under the [MIT License](LICENSE), like the rest of the starter.
