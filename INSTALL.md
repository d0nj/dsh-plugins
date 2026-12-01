# Installing these bundles into a dsh profile

Each package is a [Cordis](https://cordis.js.org) bundle. Installing one adds rows to the profile's
plug-in tree from its `cordis.patch.yml`, and the Harness loads compiled JavaScript from `dist/`, so
the package must be built before it is linked.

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

1. Build the package. From the repository root:

   ```bash
   pnpm install
   pnpm --filter @d0nj/dsh-<dir> build
   ```

2. Add a `link:` dependency pointing at the package directory and add the package name to
   `dsh.profile.bundles` in the profile's `package.json`:

   ```json
   {
     "name": "dsh-profile-<profile>",
     "private": true,
     "dependencies": {
       "@d0nj/dsh-native-tools": "link:<repo>/packages/native-tools",
       "@d0nj/dsh-ui-custom": "link:<repo>/packages/ui-custom"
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

3. Install the links in the profile directory:

   ```bash
   cd ~/.dsh/profiles/<profile>
   pnpm install
   ```

   The profile pins `nodeLinker: hoisted` and `autoInstallPeers: false`. Nothing is published for a
   `link:` dependency, so the package is used exactly as built.

4. Restart the Host. Plugin modules run in-process, so neither a new bundle nor a rebuilt module is
   loaded until the Harness restarts. A change confined to a browser half only needs a page reload
   after `pnpm build`.

To remove a bundle, delete its `dsh.profile.bundles` entry and its dependency, then `pnpm install`
again. `plugin_manager` (`install_bundle`/`remove_bundle`) performs the same edits for an absolute
package path.

## `@d0nj/dsh-native-tools`

The engines are a N-API addon, `native/dsh-natives.<platform>-<arch>.<hash>.node`. The published
tarball carries one prebuilt addon per target, so an installed copy needs no toolchain. Building from
source does:

- **Rust 1.99.1**, pinned by `rust-toolchain.toml` at the repository root. The crate lives in
  `crates/dsh-natives` and is built by `pnpm --filter @d0nj/dsh-native-tools build:native`, which
  compiles only the host platform into `packages/native-tools/native/` (gitignored). The filename
  carries a content hash because Windows refuses to overwrite a loaded `.node`; the loader picks the
  newest match by mtime.
- **`DSH_NATIVE_WASM=1`** compiles the WebAssembly grammar support, which pulls wasmtime and
  therefore needs **cmake** on `PATH`. Without the variable the addon is smaller and reports wasm
  translations as unavailable; the ten linked grammars and both AST tools still work.
- A missing addon is not fatal: the `native-tools` row logs one error and registers nothing, leaving
  the shipped file and search tools in place. The same fallback is why a profile that looks correct
  but runs the stock tools usually has a `.node` that was never built or never packed.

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
- `pnpm --filter @d0nj/dsh-<dir> build` must have run after the last source change; `dist/` is what
  the Host loads, never `src/`.
