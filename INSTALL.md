# Installing these bundles into a dsh profile

Each package is a [Cordis](https://cordis.js.org) bundle published to npm. Installing one adds rows
to the profile's plug-in tree from its `cordis.patch.yml`, and the Harness loads compiled JavaScript
from the `dist/` directory shipped in the tarball — nothing is built on the installing machine.

## Packages

| Package | Patch rows (`id`) | Adds |
|---|---|---|
| `@d0nj/dsh-websearch-multi` | `websearch-multi`, override of `web` | Thirteen `web_search` backends, four `web_fetch` backends, three combo providers behind the existing `ctx.web` seam. |
| `@d0nj/dsh-ui-custom` | `ui-custom` | Thirty light/dark theme presets, colour tokens, typography, radius/density geometry, a Theme Studio panel, highlighted `write`/`edit`/`apply_patch` cards, and the chat narration renderers plus their prompt section. |
| `@d0nj/dsh-git-bash` | `git-bash` | A real `bash` tool on Windows backed by Git Bash, beside the shipped `pwsh` tool. |
| `@d0nj/dsh-browser` | `browser` | A headless-by-default Chromium driven over the DevTools protocol through the `browser` tool. |
| `@d0nj/dsh-init` | `init` | The `/init` command, which queues a repository-survey brief for the agent. |
| `@d0nj/dsh-stats` | `stats` (Host route + browser page) | A **Token usage** page with lifetime totals and a models.dev spend estimate. |
| `@d0nj/dsh-codemode` | `preset-codemode` | A `run_code` tool and a Codemode preset that composes tools from inside one TypeScript program. |
| `@d0nj/dsh-native-tools` | `native-tools` | Rust-backed `grep`, `glob`, `read`, `edit`, `ast_grep`/`ast_edit` through an N-API addon, plus an opt-in Rust `write`. |
| `@d0nj/dsh-agent-rules` | none (deprecated) | Nothing. Remove it from profiles; see below. |

## Installing

A profile directory is `~/.dsh/profiles/<profile>/` (`$DSH_HOME/profiles/<profile>/` when `DSH_HOME`
is set). It holds `package.json`, a `pnpm-workspace.yaml` whose only workspace is `.`, and
`cordis.yml`, which is deliberately an empty entry list: the tree is composed from the bundles listed
in `package.json`.

1. Add the published packages as registry dependencies and list them in `dsh.profile.bundles` in the
   profile's `package.json`:

   ```json
   {
     "name": "dsh-profile-<profile>",
     "private": true,
     "dependencies": {
       "@d0nj/dsh-native-tools": "^1.0.0",
       "@d0nj/dsh-ui-custom": "^1.0.0"
     },
     "dsh": {
       "profile": {
         "bundles": [
           "@deepseek-ai/dsh-base",
           "@deepseek-ai/dsh-web-app",
           "@d0nj/dsh-ui-custom",
           "@d0nj/dsh-native-tools"
         ]
       }
     }
   }
   ```

   `bundles` is composed in order, so the Harness's own base bundles stay first. A profile's own
   `cordis.patch.yml` outranks every bundle patch, so override individual keys there rather than
   editing the package.

2. Install in the profile directory:

   ```bash
   cd ~/.dsh/profiles/<profile>
   pnpm install
   ```

   The profile pins `nodeLinker: hoisted` and `autoInstallPeers: false`. `pnpm add @d0nj/dsh-<dir>`
   writes the dependency entry for you; the `dsh.profile.bundles` entry still has to be added by
   hand.

3. Restart the Host. Plugin modules run in-process, so a newly installed bundle is not loaded until
   the Harness restarts. An upgrade confined to a browser half (`@d0nj/dsh-ui-custom`,
   `@d0nj/dsh-stats`) only needs a page reload once `pnpm install` has pulled the new version.

To remove a bundle, delete its `dsh.profile.bundles` entry and its dependency, then `pnpm install`
again. `plugin_manager` (`install_bundle`/`remove_bundle`) performs the same edits for an absolute
package path.

## `@d0nj/dsh-native-tools`

The engines are a N-API addon, `native/dsh-natives.<platform>-<arch>.<hash>.node`. The published
tarball carries a prebuilt addon for **win32-x64, linux-x64 and darwin-arm64**, so an installed copy
needs **no Rust toolchain, no cmake and no build step**; `pnpm install` in the profile directory is
the whole procedure.

A missing addon is not fatal: the `native-tools` row logs one error and registers nothing, leaving
the shipped file and search tools in place. A profile that looks correct but runs the stock tools
almost always has no `.node` for its platform — check the log line, not the config.

Users on **linux-arm64** find no prebuilt addon in the tarball, because packing every platform would
triple its size. The addons are attached to the package's [GitHub
releases](https://github.com/d0nj/dsh-plugins/releases) as well: download the
`dsh-natives.linux-arm64.<hash>.node` asset and drop it into the installed package's `native/`
directory (`~/.dsh/profiles/<profile>/node_modules/@d0nj/dsh-native-tools/native/`). The loader picks
the file matching the running platform by modification time, so no further configuration is needed.

**darwin-x64** has no prebuilt addon at all: no macOS Intel runner builds one. That platform either
builds the addon from source — see the contributor section below — or runs with the shipped tools.

`grammars.json` pins the wasm grammar manifest by SHA-256 and byte size. `grammarAutoDownload: true`
fetches `<name>.wasm.zst` from `grammarBaseUrl` into `grammarDir` (`~/.dsh/grammars`) on first use;
a hash or size mismatch is refused, never installed.

### Switches worth knowing

| `native-tools` config | Default | Effect |
|---|---|---|
| `grep` / `glob` / `read` / `edit` | `true` | Register that tool at all. |
| `write` | `false` | Register the Rust `write`. It omits the shipped tool's `sandbox_permissions`/`justification` parameters and its forwarded execution policy, so leave it off in a profile that relies on `ctx.fs` sandbox enforcement. |
| `astGrep` / `astEdit` | `true` | Register the deferred AST tools; they cover the linked grammars only. |
| `readSummaryMinLines` | `200` | Shortest file `summarize: true` parses; `0` disables summaries. |
| `grammarAutoDownload` | `true` | Fetch a pinned wasm grammar on first need. |

The row registers each definition into the agent's own scope on `agent/created`; a profile- or
preset-level duplicate instead throws `tool "grep" is already registered`. Mount it once.

## `@d0nj/dsh-ui-custom`

The narration toggles live under the `ui-custom` row, which is also the settings namespace the Theme
Studio panel reads:

| `ui-custom` config | Default | Effect |
|---|---|---|
| `basePreset` | `none` | Preset to build on, or `none` for the shipped theme. |
| `geometry.radius` / `geometry.density` | `8` / `comfortable` | Corner radius (0–24 px) and spacing scale. |
| `narration.enabled` | `true` | Master switch: `false` skips the prompt section **and** every chat renderer. |
| `narration.liveReasoning` | `true` | Live assistant-step renderer; off restores the shipped row with its message actions and inline images. |
| `narration.verboseTools` | `true` | Verbose tool-call renderer; off restores the shipped tool rows. |
| `narration.contextCards` | `true` | Framed context card; off restores the shipped disclosure row. |
| `narration.intentLine` | `true` | Prompt rule asking for one sentence of intent per tool call. |
| `narration.parallelReads` | `true` | Prompt rule asking for independent read-only calls to be batched. |
| `narration.intentWords` | `24` | Upper bound on the intent sentence, 8–60 words. |

Every token override must set both `light` and `dark`; a one-mode token is rejected. The prompt rules
(`enabled`, `intentLine`, `parallelReads`, `intentWords`) are read by the Host, so changing them needs
a restart, while the renderer flags take effect live.

`@d0nj/dsh-narration` is retired: its renderers and prompt section moved here. Move any values from an
old `narration` row into `narration` under the `ui-custom` row, and drop the standalone package.

## Deprecated: `@d0nj/dsh-agent-rules`

The shipped `@deepseek-ai/dsh-agent-instructions` now does the discovery and framing this bundle
existed to replace. The package is intentionally empty: its bundle patch is `[]`, so it contributes
no rows. Keeping it installed is not harmless — it used to disable the shipped loader and restate
preset configs — so remove `@d0nj/dsh-agent-rules` from `dsh.profile.bundles` and from the profile's
dependencies, then `pnpm install` and restart. The shipped loader takes over on that restart.

## Checking an install

- `plugin_manager` with `list_plugins` reports the rows a profile resolves.
- A bundle is skipped entirely when its declared `dsh-*` peer ranges do not satisfy the running
  Harness version. Compare the profile's Harness version with the `peerDependencies` in the affected
  package before debugging anything else.
- To upgrade, widen or raise the range in the profile's `package.json` (or `pnpm update
  @d0nj/dsh-<dir>`), `pnpm install`, and restart the Host. `dist/` ships inside the tarball, so there
  is nothing to build after an update.

## Maintainer only: the first `@d0nj/dsh-native-tools` publish

npm authentication for this repository is OIDC trusted publishing only, and a trusted publisher cannot
make a package's first version installable by itself: npm stages a name that does not exist yet as the
public placeholder `0.0.0-stage`, and the real version stays hidden until a maintainer approves it with
2FA. That approval is the one manual step in the pipeline, and `@d0nj/dsh-native-tools` is the only
package it applies to. Later releases publish straight through.

The bot's first release of that package staged `1.0.0` — the tarball carrying all three prebuilt
addons — created the tag `@d0nj/dsh-native-tools@1.0.0`, and attached every platform's `.node` to the
GitHub release. What remains is the approval, and it has to happen within two days of the trusted
publisher's first use, after which the trust relationship expires and must be recreated:

```bash
npm stage list
npm stage view <stage-id>
npm stage approve <stage-id>
```

`npm stage approve` prompts for the account's 2FA code; the **Staged Packages** tab on npmjs.com does
the same. Approving `1.0.0` puts the tarball, addons included, on the registry.

Where staged publishing is unavailable — an account whose trusted publisher still allows direct
`npm publish` — publish the first version by hand instead:

```bash
npm login
cd packages/native-tools
npm version 1.0.0 --no-git-tag-version
pnpm build
pnpm build:native
npm publish --access public
cd ../..
git add packages/native-tools/package.json
git commit --message "chore(native-tools): set 1.0.0 for the manual first publish"
git push origin main @d0nj/dsh-native-tools@1.0.0
```

`build:native` needs the Rust toolchain from `rust-toolchain.toml`; set `DSH_NATIVE_WASM=1` to also
compile the wasm grammar support (needs cmake). The hand-published `1.0.0` tarball carries only the
maintainer's own platform addon — acceptable for a bootstrap version, and the next bot release packs
all three tarball platforms again. The bot has already pushed the `1.0.0` tag, so a hand publish of
`1.0.0` matches it; a package that has no tag yet needs one backfilled, because semantic-release
starts an untagged package at `1.0.0` and the manual version and the tag must agree.


## Developing and contributing in this repo

Everything in this section is for people hacking on the bundles. Users installing from npm never
need any of it.

- `pnpm install` at the repository root, then `pnpm build` compiles every package to `dist/`;
  `pnpm typecheck`, `pnpm test` and `pnpm check` are the other gates. `dist/` is what the Host
  loads, never `src/`, so rebuild after every source change.
- To load a locally built package into a profile, point its dependency at the package directory with
  a `link:` specifier (or use `plugin_manager` with the absolute path). Nothing is published for a
  `link:` dependency, so the package is used exactly as built: rebuild, `pnpm install` in the
  profile directory, and restart the Host.
- **Rust 1.99.1**, pinned by `rust-toolchain.toml` at the repository root, builds the N-API addon.
  The crate lives in `crates/dsh-natives` and is built by `pnpm --filter @d0nj/dsh-native-tools
  build:native`, which compiles only the host platform into `packages/native-tools/native/`
  (gitignored). The filename carries a content hash because Windows refuses to overwrite a loaded
  `.node`; the loader picks the newest match by mtime.
- **`DSH_NATIVE_WASM=1`** compiles the WebAssembly grammar support, which pulls wasmtime and
  therefore needs **cmake** on `PATH`. Without the variable the addon is smaller and reports wasm
  translations as unavailable; the ten linked grammars and both AST tools still work.
