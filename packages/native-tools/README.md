# @d0nj/dsh-native-tools

Rust replacements for the DeepSeek Harness `grep`, `glob`, `read` and `edit` tools. The search, line-windowing and literal-replacement engines are a N-API addon linked into the Host process; the model-facing contract, result envelopes, presentation cards and filesystem intents stay exactly as the shipped tools define them.

## Why

The shipped `grep` and `glob` spawn a packaged ripgrep for every call and parse its `--json` stream back in JavaScript. `read` re-slices multi-megabyte strings on the JS thread and `edit` re-implements literal matching per provider. This bundle moves those bodies into Rust, in-process, on the libuv thread pool:

| Call | Shipped | This bundle |
|---|---|---|
| `grep` (this repo, warm, 222 matches) | 43.8 ms spawn + NDJSON parse | 33.3 ms, no process |
| `glob` (this repo, warm, 203 paths) | 43.2 ms spawn + sort | 16.8 ms, no process |
| `read` (2000 lines) | JS scan | Rust scan, same envelope |
| `edit` | provider-side `indexOf` | Rust match/count/CRLF, provider-side CAS write |

The win is the removed fork/exec and the removed JSON round trip, not a faster regex engine: both run the same `grep-searcher`.

## How it mounts

The shipped `tool-fs` and `tool-fs-search` rows live inside every agent preset, and a patch cannot reach a preset's inner rows by id. So this row registers **nothing** on its own scope. It listens for `agent/created` and registers each definition into that agent's own scope, where a nearer definition shadows the preset's by name — the same mechanism `@d0nj/dsh-agent-rules` uses for its system-prompt section. A profile-level or preset-level duplicate would instead throw `tool "grep" is already registered`.

Consequences worth knowing:

- `write`, `apply_patch` and `read_image` keep the shipped implementation. `write` therefore still runs the observation and `fs/write-intent` policy that pairs with the `read` observations this bundle emits.
- On the Desktop build this profile change was picked up by the running Host without a restart; if a build does not, restart the app — the Host composes the profile at boot.

## AST tools

Two deferred tools ride the same addon (`deferLoading`, so they cost no prompt space until called):

| Tool | What it does |
|---|---|
| `ast_grep` | Structural search with ast-grep pattern syntax (`$A` one node, `$$$ARGS` many, `$_` anonymous), language inferred from extension or set with `lang`, capped at 50 matches, captures reported as `A=alpha` |
| `ast_edit` | Structural rewrite: `pat` + `out`, defaults to a dry run that writes nothing and returns a preview token; `dry_run: false` with that token re-derives the tree and refuses if anything changed, then writes through `ctx.fs.writeText` with the `fs/edit-intent` |

Compiled-in grammars: TypeScript, TSX, JavaScript, JSON, Rust, Python, Bash, Markdown, YAML, Go — 6.85 MB of the addon, which is why the language set is a deliberate list rather than "all of tree-sitter".

Three grammar facts baked into the crate, all measured rather than assumed: Python, Rust and Go need `µ` as the pattern expando because `$` is not an identifier character there; Markdown parses only through its block grammar and only with a trailing newline, so the addon pads and strips it; a JSON member pattern (`"$K": $V`) parses as multiple roots unless it is wrapped in a whole document.

## Summaries and WebAssembly grammars

`read` takes `summarize: true`: files at or above `readSummaryMinLines` have each long function body replaced by a `… +N lines (kind)` marker, so the signature and the last line of the body survive while the middle — which is what usually fits in a read anyway — stops costing tokens. The parse happens in Rust (`summarize_code`), 20 ms for a normal file.

Languages outside the ten linked grammars are parsed through **WebAssembly grammars**: the addon compiles with `wasm-grammars` (turning on `tree-sitter`'s wasm feature and wasmtime), and loads a `<id>.wasm` module from the grammar directory through a `WasmStore`. `@d0nj/dsh-native-tools` ships `grammars.json`, a hash-pinned manifest; on the first read of a `.lua`, `.rb`, `.sql` or similar file it downloads `<name>.wasm.zst` from the configured base URL, decompresses it in the addon, checks the SHA-256 and the byte size against the pin, and only then writes it. A mismatch is refused, never installed.

Two honest limits:

- `ast_grep` and `ast_edit` cover the **linked** grammars only. `ast-grep-core` builds its own parser inside `StrDoc`, so it cannot reach a wasm language; supporting them would mean vendoring that crate, which is what oh-my-pi does.
- The wasm-enabled addon is 19.7 MB against 9.6 MB without it. `DSH_NATIVE_WASM=1` turns the feature on at build time and CI sets it; a local build without the variable stays small and simply reports wasm translations as unavailable.

## Diff engine

Every applied change is diffed in Rust (`similar`, three-line context, one hunk per separated edit) and handed to the presentation card as `{path, oldText, newText}`. That replaced a hand-rolled prefix/suffix scan in this package that collapsed scattered edits into one wide block, so `edit` now reports each hunk the way the shipped tool does.

`write` is built on the same engine and is **opt-in** (`write: false`). It mirrors the shipped contract — `{path, operation, before, after}`, a `Created file`/`Updated file` envelope, and a diff card from the same hunks — and writes through `ctx.fs.writeText` with the `fs/write-intent` waterfall. One gap keeps it off by default: the shipped tool also forwards a sandbox execution policy as a fifth argument and advertises `sandbox_permissions`/`justification` parameters; this one does neither, so a profile that relies on `ctx.fs` sandbox enforcement should leave it disabled.

## Config

| Key | Default | Meaning |
|---|---|---|
| `grep` / `glob` / `read` / `edit` | `true` | Register that tool at all |
| `write` | `false` | Register the Rust-backed write tool |
| `astGrep` / `astEdit` | `true` | Register the deferred AST tools |
| `grepMaxMatches` | `250` | Matches kept in the model-visible result |
| `grepMaxLineBytes` | `2000` | Per-line preview cap, UTF-8 bytes |
| `globMaxResults` | `100` | Paths kept in the model-visible result |
| `readLimit` | `2000` | Maximum lines one `read` may request |
| `readMaxLineLength` | `2000` | Per-line character cap |
| `readMaxBytes` | `51200` | Byte budget for returned lines |
| `readSummaryMinLines` | `200` | Shortest file `summarize: true` will parse; `0` disables it |
| `readSummaryMinBodyLines` | `6` | Shortest function body a summary elides |
| `grammarDir` | `~/.dsh/grammars` | Where wasm grammars are cached |
| `grammarBaseUrl` | stencil-hq `v1` release | Where pinned grammar assets come from |
| `grammarAutoDownload` | `true` | Fetch a pinned grammar on first need |
| `timeoutMs` | `30000` | Cooperative budget, enforced through the abort signal |

## Behaviour parity

Reproduced: grep's `include` whitelist and its three rejection messages, gitignore/hidden rules (ripgrep's own, including the "`.gitignore` only inside a repository" rule), VCS directory exclusions in `glob`, mtime ordering, `No matches found` / `No files found`, the `Found {kept} of {seen} matches` header, `Line {n}: {text}` grouping, `(Showing {a} of {b} paths. …)`, ` (line truncated)` and `(line is not valid UTF-8)`, read's `<path>/<type>/<content>` envelope and all three footers, edit's strictly literal matching with `FS_EDIT_NOT_FOUND` / `FS_AMBIGUOUS_EDIT`, CRLF preservation, and each tool's call/result card.

Deliberately not reproduced, in order of consequence:

- **Spill store.** Shipped saves an over-cap result to `ctx.spillStore` and prints a locator. Over-cap results here print the "could not be saved" recovery line instead, because the addon only carries the retained slice across the boundary.
- **Sandbox escalation fields.** No `sandbox_permissions` / `justification` parameters and no `[sandbox: …]` denial marker; provider errors surface with their own message and code.
- **Streaming reads.** Files are always read whole through `ctx.fs.readText`; the shipped 10 MiB `streamText` route is absent.
- **Read `lang` hint** and the multi-hunk diff metadata (`diff` is not a runtime dependency here, so one hunk is produced per edit).

Read-only tools bypass nothing: `read` still resolves through `ctx.fs`, and `grep`/`glob` were already unconfined (they spawn ripgrep directly). `edit` still writes through `ctx.fs.writeText` with the intent from `fs/edit-intent`, so the session's mode, CAS version guard and observation watermark all stay in force.

## Build

```bash
pnpm --filter @d0nj/dsh-native-tools build:native   # cargo → native/<platform>-<arch>.<hash>.node
pnpm --filter @d0nj/dsh-native-tools build          # tsc → dist/
pnpm --filter @d0nj/dsh-native-tools test           # cargo + node --test over the real addon
```

The crate lives at `crates/dsh-natives` and is built for N-API v9 (Host runs Electron 44 / Node 24 / napi 10). Only the host platform is built, so a publish needs one prebuild per shipped target (`win32-x64`, `linux-x64`, `linux-arm64`) plus a Rust toolchain in CI; macOS builds from source.

Addon files carry a content hash in their name because Windows keeps a loaded `.node` mapped and refuses an overwrite: a rebuild while the Harness is running writes a new file, and the loader picks the newest match by mtime. Old files are pruned on the next build once they are unlocked. A missing addon is not fatal: the row logs one error and registers nothing, leaving the shipped tools in place.

## CI

`.github/workflows/ci.yml` installs a Rust toolchain when the runner has none, caches `~/.cargo` with `target`, runs `turbo run build:native build typecheck test check`, and then packs this package and fails if the tarball has no hashed `.node` — the loader falls back silently, so that check is what keeps a broken artifact from shipping.

`.github/workflows/publish.yml` builds the addon on `ubuntu-latest` and `windows-latest`, uploads the two artifacts, and the release job downloads them into `native/` before packing, so one tarball carries every prebuilt platform and the loader picks the match at install time. `linux-arm64` is built on `ubuntu-24.04-arm` as a GitHub release asset only, and macOS is not in that matrix.

## Deps

Peers (mirrored in `devDependencies`): `@deepseek-ai/cordis ~4.1.0`, `dsh-agent` / `dsh-fs` / `dsh-tools` / `dsh-working-directory` `^0.2.2-rc.5`, `@deepseek-ai/schemastery ~3.19.0`. The TypeScript half has no runtime dependency of its own; the addon is the only binary artifact.
