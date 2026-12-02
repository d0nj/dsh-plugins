# Repository Guidelines

## Project Overview

Turborepo monorepo of [Cordis](https://cordis.js.org) bundles ("dsh plugins") for DeepSeek Harness. Each package is a bundle: `package.json` declares `dsh.bundle.patch` → `cordis.patch.yml`, which inserts rows into a dsh profile. The Harness loads compiled JS from `dist/`, never `src/`.

| Package | Dir | Read first |
|---|---|---|
| `@d0nj/dsh-websearch-multi` | `packages/websearch-multi` | [`packages/websearch-multi/AGENTS.md`](packages/websearch-multi/AGENTS.md) |
| `@d0nj/dsh-ui-custom` | `packages/ui-custom` | [`packages/ui-custom/AGENTS.md`](packages/ui-custom/AGENTS.md) |
| `@d0nj/dsh-git-bash` | `packages/git-bash` | [`packages/git-bash/AGENTS.md`](packages/git-bash/AGENTS.md) |
| `@d0nj/dsh-agent-rules` | `packages/agent-rules` | [`packages/agent-rules/AGENTS.md`](packages/agent-rules/AGENTS.md) |
| `@d0nj/dsh-browser` | `packages/browser` | [`packages/browser/AGENTS.md`](packages/browser/AGENTS.md) |
| `@d0nj/dsh-init` | `packages/init` | [`packages/init/AGENTS.md`](packages/init/AGENTS.md) |
| `@d0nj/dsh-stats` | `packages/stats` | [`packages/stats/AGENTS.md`](packages/stats/AGENTS.md) |
| `@d0nj/dsh-codemode` | `packages/codemode` | [`packages/codemode/README.md`](packages/codemode/README.md) |

Read the package file before touching that package's `src/`. This file covers only what is shared.

## Architecture & Data Flow

```
pnpm-workspace.yaml (packages/*)
  → turbo run <task>            task graph, dist/** cached
  → package: tsc -p tsconfig.build.json → dist/
  → Harness: dsh.bundle.patch → cordis.patch.yml → profile rows
  → Harness loader: package.json main = dist/index.js → apply(ctx, config), or a service class
```

Three layers every plugin follows:

1. **Manifest** — `dsh.bundle.patch` (every package) and `dsh.client` (browser half: ui-custom, stats).
2. **Host entry** `src/index.ts` — `name` (bare directory name), `inject`, `Config` (schemastery), and either `apply(ctx, config)` returning a disposer or, in `git-bash` only, a default-exported service class whose static `Config` holds the schema.
3. **Seam usage** — obtain capabilities from `ctx` only (`ctx.web`, `ctx.logger(name)`, `ctx.get('credentials')`, `ctx.effect`); `inject` guarantees their presence.

No entry throws on bad user config: validate cross-field constraints, `logger.warn`/`logger.error`, skip that row. The Host runs in-process, so a module change needs a Harness restart.

### Patch files

- `cordis.patch.yml` holds `- insert:` rows: `id` (= plugin `name`), `name` (= npm name), `config`.
- A profile's own patch **outranks** the bundle's, so bundles ship complete defaults and profiles override selected keys. Do not override sibling plugin rows (e.g. the `web` row) from a bundle patch.
- Row `id` is also the settings/config namespace the client side reads.

## Key Directories

```
packages/<name>/
  src/index.ts            plugin entry (apply, or a service class)
  src/*.test.ts           node:test suites, co-located
  cordis.patch.yml        profile rows
  locale/{en,zh}.json     meta.title / meta.description only (no i18n calls in src)
  icon.svg  README.md  package.json
  tsconfig.build.json     → dist/   (excludes *.test.ts)
  tsconfig.test.json      → dist-test/ (includes everything, for tests)
  tsconfig.json           editor-only (--noEmit), referenced by no script
  scripts/stamp-client.mjs  client packages only; build runs it after tsc
scripts/                  repo-level tooling (semantic-release driver)
.github/workflows/        ci.yml (verify), publish.yml (semantic-release → npm)
```

## Development Commands

```bash
pnpm install             # workspace + real Harness type packages
pnpm build               # tsc → dist/; client packages then run scripts/stamp-client.mjs
pnpm typecheck           # tsc -p tsconfig.test.json --noEmit
pnpm test                # pretest compiles dist-test/, then node --test
pnpm check               # node --check on emitted entry points
pnpm clean               # rm dist/ dist-test/
pnpm exec turbo run build:native build typecheck test check   # exactly what CI runs
pnpm release:dry         # semantic-release dry run for every package (needs GITHUB_TOKEN)
pnpm release             # release every changed package; publish.yml runs this
```

Per package:

```bash
pnpm --filter @d0nj/dsh-<dir> build|test|typecheck|check|clean
pnpm --filter @d0nj/dsh-<dir> exec tsc -p tsconfig.test.json   # rebuild dist-test after edits
node --test dist-test/<subject>.test.js
node --test --test-name-pattern="<regex>" "dist-test/**/*.test.js"
```

Caveats:
- `pnpm lint` and `turbo run lint` are wired but no package defines a `lint` script — **no linter exists**; tsc strictness is the only static gate. Don't add a lint config silently.
- `check` runs `node --check` over a **hardcoded** file list in each `package.json`. A new emitted entry file must be added there or it escapes the gate.
- `pnpm build` is what a profile loads. `dist-test/` never ships.
- Root `dev:websearch-multi` is a one-shot build, not a watcher.

Turbo caching:
- Local cache is `.turbo/cache`; CI restores it with `actions/cache` (key `turbo-<os>-<sha>`). Only `cache/` is cached — `.turbo` also holds auth cookies.
- Remote Cache needs `TURBO_TOKEN` + `TURBO_TEAM` (`gh secret set …`, token from `vercel.com/account/tokens`). Without them turbo prints `Remote caching disabled`; `turbo login` is optional.
- `test`/`check` declare `outputs: []`, so a hit skips execution and replays logs — only sound while those suites stay offline and deterministic.
- Debug a miss with `pnpm exec turbo run <task> --dry=json` or `--force`.

## Code Conventions & Common Patterns

**TypeScript / ESM** — `tsconfig.base.json` is the truth; extend it, never loosen:
- `NodeNext` + `"type": "module"` ⇒ relative imports **must** end in `.js`.
- `verbatimModuleSyntax` ⇒ type-only imports use `import type`.
- `strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `noUnusedLocals/Parameters`, `isolatedModules`.
- Optional fields: conditionally spread (`...(v === undefined ? {} : { k: v })`), never assign `undefined`.
- `skipLibCheck` is required: Harness `.d.ts` reference peer types they don't declare.

**Naming**
- Dir kebab-case; npm `@d0nj/dsh-<dir>`; patch row `id` = bare dir name, as is the `name` export where the entry has one.
- Declarative catalogs: `SEARCH_ADAPTERS`, `FETCH_ADAPTERS`, `PRESETS`, `TOKEN_SPECS` keyed by id, plus `*_IDS` arrays and `is*Id()` guards.
- Tests `src/<subject>.test.ts`; commit scopes use the package directory name (`feat(websearch-multi): …`).

**Schemastery**
- Annotate `Config` explicitly as `z<PluginConfig>`; inferred chains leak cosmokit store paths into published `.d.ts`.
- `z.object`, `.dict`, `.union([z.const(...)])`, `.default`, `.min/.max/.step`, `.role('secret')`, `.role('credential-ref')`, `.volatile()`.

**Async & state**
- `async/await` only; `AbortSignal` as trailing optional param; fan-out via `Promise.allSettled`.
- `readonly` fields, `#private` class members, pure merge/resolve/fusion functions with side effects pushed to the edges.

## Important Files

| Path | Why |
|---|---|
| `tsconfig.base.json` | compiler truth; `globalDependencies` in turbo |
| `turbo.json` | task graph: `test`/`check` depend on `build`, `typecheck` on `^build` |
| `pnpm-workspace.yaml` | `packages/*` only — no `workspaces` field, so npm/yarn won't link |
| `scripts/release.mjs` | runs semantic-release once per public package, each with its own `<name>@<version>` tag format |
| `.github/workflows/ci.yml` | `turbo run build:native build typecheck test check` + `pnpm pack --dry-run` per non-private package, plus a check that the native-tools tarball carries its `.node` |
| `crates/dsh-natives/` | N-API addon: in-process grep, glob, read windowing and summaries, literal edit, the line diff engine, AST search/rewrite and wasm grammars for `packages/native-tools` |
| `.github/workflows/publish.yml` | semantic-release on `main`: version from Conventional Commits, tag, GitHub release, npm upload; npm auth is OIDC trusted publishing only, no `NPM_TOKEN` |

## Runtime / Tooling Preferences

- **Node ≥ 22** (CI pins `22.14.0`), **pnpm 12.8.2** (`packageManager` field, both workflows, lockfile v9).
- **Rust 1.99.1** (`rust-toolchain.toml`) builds the N-API addon behind `packages/native-tools` from `crates/dsh-natives`. `build:native` is a turbo task with `native/**` outputs, so any package whose tests load the addon needs a toolchain; a missing addon is a soft failure at runtime by design.
- The addon crate sets `[lib] test = false`: a N-API cdylib cannot be linked into a `cargo test` executable on Linux (`undefined symbol: napi_*`). Behaviour is covered by `node:test` against the loaded addon instead, which runs on every platform.
- `DSH_NATIVE_WASM=1` compiles the WebAssembly grammar support, which pulls wasmtime and **needs `cmake`**; both workflows install it. Turbo's `env` list carries the flag into `build:native` and `test`, and strict env mode would otherwise strip it.
- **ESM only** — no CJS, no dual exports. `require()` of these packages fails.
- Turborepo for ordering/caching only: no project references, no `tsc -b`; `tsBuildInfoFile` is inert (nothing sets `incremental`/`composite`).
- Harness peers follow the runtime line (`@deepseek-ai/cordis ~4.1.0`, `schemastery ~3.19.0`, `dsh-* ^0.2.2-rc.5`) and are **duplicated into `devDependencies`** so `pnpm install` supplies real types. Keep both lists identical. Keep each `dsh-*` range inside the running Harness minor line: the Host skips any bundle whose declared `dsh-*` peers do not satisfy its own version, so an exact pin silently disables every plugin on the next Harness release.
- No runtime third-party dependencies: Node globals (`fetch`, `URL`, `AbortSignal`) only.
- Secrets live in the dsh credential store, never files. `.gitignore` fuses two patterns into one token (`.env.local*.tgz`), so `*.tgz` and `.env.local` are *not* ignored.

## Releasing

`RELEASING.md` is the procedure; these are the invariants an agent must not break.

- Never edit a version by hand: Conventional Commits decide it, and each package versions from its own `<name>@<version>` tag.
- Keep the workflow filename `publish.yml`; it is the trusted publisher registered on npm.
- npm auth is OIDC trusted publishing, with no `NPM_TOKEN` secret. A package missing from the registry needs one first publish (a staged approval or a manual publish plus its tag).
- The native tarball carries exactly one addon per packed platform (linux-x64, win32-x64); linux-arm64 ships as a GitHub release asset only, and macOS builds from source. `publish.yml` asserts exactly those two and rejects any other platform before Release, so do not skip or weaken that step.
- Each package keeps its own generated `CHANGELOG.md`; never edit it by hand, and never disable the changelog or git plugin in [`release.config.mjs`](release.config.mjs).
- `crates/**`, `Cargo.toml`, `Cargo.lock`, `rust-toolchain.toml` and `rustfmt.toml` are `@d0nj/dsh-native-tools` sources: [`scripts/release-scope.mjs`](scripts/release-scope.mjs) scopes that package to them, and every other package stays scoped to its own directory.
- Release commits are `chore(release): <name>@<version> [skip ci]`, from `${nextRelease.gitTag}` in [`release.config.mjs`](release.config.mjs).
- `build:native` and `test` declare `DSH_NATIVE_WASM` in turbo `env` and `RUSTUP_HOME` in `passThroughEnv`; strict env mode drops undeclared variables, so removing either breaks the addon build.

## Testing & QA

- **`node:test` + `node:assert/strict`**, no vitest/jest/mocha. Tests execute compiled output from `dist-test/`, so dist and source cannot diverge silently.
- `pretest` (`tsc -p tsconfig.test.json`) is the emitting compile; `typecheck` is the same config with `--noEmit`.
- Naming: `src/<subject>.test.ts`; `describe(<exported symbol group>)` + `it('<behavior sentence>')`; assertion messages act as labels.
- No mocking libraries and no network: swap `globalThis.fetch` via a `stubFetch(handler)` helper (restore in `finally`), build `Response` with a small `json(body, status)` helper, and inject stubs through the seam's constructor/lookup instead of module mocking.
- Permanent tests target behavior, boundaries, invariants, errors — not wiring or forwarding.
- Before claiming done: `pnpm exec turbo run build:native build typecheck test check`, plus the runtime check relevant to the change. Tests are not proof for UI/browser behavior.
