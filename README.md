# d0nj plugins for DeepSeek Harness

A collection of [Cordis](https://cordis.js.org) bundles for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness), managed as a Turborepo monorepo.

Each package is a `dsh` bundle: it declares `dsh.bundle.patch` in its `package.json`, and installing it adds rows to a profile. The Harness loads compiled JavaScript from `dist/`, which the published tarballs ship.

## Packages

| Package | What it adds |
|---|---|
| [`@d0nj/dsh-websearch-multi`](packages/websearch-multi) | Thirteen `web_search` backends, four `web_fetch` backends and three combo providers behind the existing `ctx.web` seam. |
| [`@d0nj/dsh-ui-custom`](packages/ui-custom) | Thirty light/dark theme presets, colour tokens, typography and radius/density geometry for the Web UI, edited live in a Theme Studio settings panel, plus chat narration: live assistant-step, verbose tool and context-card renderers with a system-prompt rule for one-line intent and batched reads. |
| [`@d0nj/dsh-git-bash`](packages/git-bash) | A working `bash` tool on Windows, backed by Git Bash, beside the shipped `pwsh` tool. |
| [`@d0nj/dsh-agent-rules`](packages/agent-rules) | `AGENTS.md`, `CLAUDE.md` and `*.local.md` as binding system-prompt sections, replacing the advisory reminder that agents can talk themselves out of. |
| [`@d0nj/dsh-browser`](packages/browser) | A headless-by-default Chromium the agent drives through the `browser` tool: pages read as numbered accessibility outlines, then clicked, typed and scrolled by ref. |
| [`@d0nj/dsh-init`](packages/init) | The `/init` command: queues a repository-survey brief so the agent writes or refreshes its `AGENTS.md`. |
| [`@d0nj/dsh-stats`](packages/stats) | A **Token usage** page in the sidebar: lifetime input, cache-read, cache-write and output totals across every Session, with charts and a models.dev spend estimate. |
| [`@d0nj/dsh-codemode`](packages/codemode) | A `run_code` tool and Codemode preset: one TypeScript program composes the other tools through `tools.*`, with `catalog.search`/`describe` for the rest. |
| [`@d0nj/dsh-native-tools`](packages/native-tools) | Rust-backed `grep`, `glob`, `read`, `edit` and `ast_grep`/`ast_edit` engines running in-process through an N-API addon, plus an opt-in Rust `write`, with wasm grammars for languages outside the linked ten. |

## Requirements

- Node.js 22 or newer
- pnpm 12.8.2
- A `dsh` installation on `PATH`

## Working in the repo

```bash
pnpm install          # install workspace dependencies and real Harness type packages
pnpm build            # compile every package to dist/
pnpm typecheck        # strict TypeScript check, tests included
pnpm test             # node --test over the compiled tests
pnpm check            # syntax-check the emitted entry points
pnpm clean            # remove dist/ and dist-test/
```

`pnpm build` produces the `dist/` a locally linked profile loads. Turbo caches it, so a change to one package rebuilds only that package and its dependents.

## Adding a plugin

1. `packages/<name>/` with a `package.json` declaring `dsh.bundle.patch`, plus `cordis.patch.yml`, `locale/en.json`, and `icon.svg`.
2. `src/index.ts` exporting `name`, `inject`, `Config`, and either `apply(ctx, config)` or a service class the Host constructs.
3. `tsconfig.build.json` extending `../../tsconfig.base.json`.
4. `pnpm install`, `pnpm build`, then install it into a profile.

## Installing a plugin into a profile

Install from npm: add the package to the profile's `dependencies` and to `dsh.profile.bundles`, run `pnpm install` in the profile directory, and restart the Harness. Nothing is built. See [`INSTALL.md`](INSTALL.md).

## Releasing

A merge to `main` releases every package the commits change, versioned by Conventional Commits from per-package `<name>@<version>` tags. See [`RELEASING.md`](RELEASING.md).
