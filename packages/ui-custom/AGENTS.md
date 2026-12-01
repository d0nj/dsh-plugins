# Repository Guidelines — `@d0nj/dsh-ui-custom`

Shared monorepo rules: [`../../AGENTS.md`](../../AGENTS.md). This file covers only this package.

## Overview

Split Host/browser Cordis bundle for the DeepSeek Harness Web UI: 30 theme presets (21 night, 9 daylight), per-token colour overrides (light + dark), optional typography overrides per role (text/code/terminal), geometry (radius + density), a "Theme Studio" settings panel with a searchable, scheme-filtered preset gallery, its own renderer for the `write`/`edit`/`apply_patch` tool cards so edit diffs are syntax-coloured, a system-prompt section for one-sentence intent and batched reads, and replacement chat renderers for the assistant step, verbose tool calls and context cards. The Host half contributes the config schema and the prompt section; the browser half owns all runtime behavior.

The narration renderers were folded in from the retired `@d0nj/dsh-narration` package: shared modules live under `src/chat/narration/`, browser modules under `src/client/chat/`.

## Architecture & Data Flow

```
src/index.ts    (Host)     Config schema + toDocument projection + narration prompt section
src/chat/narration/        shared narration modules: prompt text, switch resolution, pacing, live call catalog, diff, ansi, reasoning, highlight, language, follow timing
src/client/chat/           browser narration: the three chat-node occupants, stylesheet, icons, scroll follow, the shared elapsed ticker
src/spec.ts     (shared)   TOKEN_SPECS, PRESETS, FONT_ROLES, FONT_FAMILY_FIELDS, FONT_SIZE_FIELDS, FONT_SIZE_RANGES, DENSITIES, DEFAULT_GEOMETRY, RADIUS_MIN/MAX
src/resolve.ts  (shared)   resolveCustomization + planTypography (pure: preset → overrides → geometry, clamps, warns)
src/highlight.ts           vendored lexer: languageForPath, tokenize, tokenizeLine, TokenKind
src/diff-model.ts          pure diff model: hunkRows, diffTotals, metaHunks, runningHunks, shortenPath
src/client/index.ts        registers presets as themes, maintains ONE override layer, applies typography, panel, tool views, chat renderers
src/client/panel.ts        Theme Studio view, hand-written React.createElement (no JSX)
src/client/toolview.ts     replaces the file-mutation tool cards; ToolDiffView + registerToolViews
src/client/hosted-fonts.ts family catalog; loads one mirror stylesheet per pick
scripts/stamp-client.mjs   rewrites tsc ESM output into the browser loader envelope at build time
```

| File | Role | Key exports |
|---|---|---|
| `src/index.ts` | Host entry, schema, config→document projection, narration prompt section | `name`, `inject = []`, `Config`, `PluginConfig`, `apply`, `toDocument` |
| `src/chat/narration/` | pure narration helpers shared by both halves | `SECTION_NAME`, `SECTION_ORDER`, `buildNarrationSection`, `switchesOf`, `NarrationSwitches`, `PacedText`, `pairSafeLength`, `RateMeter`, `narrateCall`, `diffLines`, `parseAnsi`, `StrippedText`, `WORD_TEXT_LIMIT`, `stripCodeBlocks`, `highlightLine`, `languageOfPath`, `expiryWait` |
| `src/client/chat/` | chat-node occupants behind the narration switches, plus the stylesheet, its shared card constants and the tool-card disclosure | `registerChat`, `flagsOf`, `CHAT_SLOT`, `ASSISTANT_KEY`, `TOOL_KEY`, `CONTEXT_KEY`, `SHADOW_PRIORITY`, `installStyles`, `CARD_RADIUS`, `CARD_CLASS`, `CARD_EASE`, `createAssistantNarration`, `createToolNarration`, `createContextNarration` |
| `src/spec.ts` | single source of truth for tokens and presets | `TOKEN_GROUPS`, `TOKEN_SPECS` (14 tokens), `TOKEN_NAMES`, `tokenSpec`, `PRESETS` (30), `PRESET_IDS`, `findPreset`, `FONT_ROLES`, `FONT_FAMILY_FIELDS`, `FONT_SIZE_FIELDS`, `FONT_SIZE_RANGES`, `DENSITIES`, `DEFAULT_GEOMETRY`, `RADIUS_MIN/MAX` |
| `src/resolve.ts` | pure merge/clamp/warn and the typography plan | `resolveCustomization`, `planTypography`, `normalizeFontList`, `geometryTokens`, `isColor`, `clamp`, `correctFontSize`, `isDensity`, `familyNames`; types `CustomizationDocument`, `ResolvedCustomization`, `Geometry`, `Typography`, `AppliedTypography`, `FontApplication` |
| `src/highlight.ts` | dependency-free lexer feeding the diff view | `TokenKind`, `Token`, `Language`, `LexerState`, `INITIAL_STATE`, `languageForPath`, `tokenizeLine`, `tokenize` |
| `src/diff-model.ts` | host hunk → numbered rows, no LCS | `DiffHunk`, `DiffRow`, `hunkRows`, `diffTotals`, `metaHunks`, `runningHunks`, `shortenPath` |
| `src/client/index.ts` | browser wiring | `apply`, `useReact`, `inject = ['theme','configForms','slots']`, `OVERRIDE_SOURCE`, `registerPanel`, `ThemeTokenOverrides` |
| `src/client/panel.ts` | Theme Studio view + styles | `ThemeStudio`, `PanelState`, `PanelActions`, `TokenRowState`, `PresetChoice` |
| `src/client/toolview.ts` | replaced diff card | `TOOL_VIEW_KEYS`, `ToolDiffView`, `toolViewComponent`, `registerToolViews`, `ToolViewProps` |
| `src/client/hosted-fonts.ts` | font catalog + on-demand stylesheet loading | `HOSTED_FONTS`, `HostedFont`, `FontCategory`, `fontSlug`, `hostedFontUrl`, `loadHostedFont`, `hostedFamilies`, `findHostedFont` |

### Browser flow (`applyInner`, `src/client/index.ts`)

1. Every `PRESETS` entry registers as a real theme through `ctx.effect(() => theme.register({id, colorScheme, tokens}))`; a taken id is reported and skipped, never fatal.
2. `form = configForms.get('ui-custom')` — the namespace equals the patch row `id`.
3. `refresh()` on `form.subscribe`: snapshot → `asDocument` → `resolveCustomization` → dispose previous layer → `theme.overrideTokens(OVERRIDE_SOURCE, resolved.tokens)`.
4. Typography is applied only when the stored `typography` section itself changed (compare its JSON to the last applied one), and then through `planTypography(resolved.typography, theme.getTheme())`, which reads the theme's current families/sizes. An in-sync theme yields no writes, so a preset, token, or geometry change cannot touch fonts. A family the document leaves empty is skipped, never used to clear the theme. Every refresh then re-requests the mirror stylesheet for each family in use, so a family the theme restored after a restart renders instead of falling back.
5. Actions write **one path each** via `form.mutate([{op:'set', path:[...], value}])`; typography actions also write the theme service immediately, so the pick is visible before the settings round trip and does not depend on the echo.
6. `registerPanel` mounts into `slots.inject('settings.section', …)` as id `ui-custom`, order `11`, label `Theme Studio`; the panel is a real component with `useState`/`useEffect` so a Host echo re-renders it.
7. `registerToolViews` claims `tool.call.toolview` for the wire keys `write`, `edit`, `apply_patch`, replacing the shipped file-mutation cards with `ToolDiffView`. Registration is skipped when React was never supplied, and the whole step is guarded like the panel mount.
8. `registerChat` claims `conversation.chat.node` for `assistant-step`, `tool-call` and `context` at `SHADOW_PRIORITY`. `flagsOf` reads both `{narration:{…}}` and the legacy flat shape, and maps `enabled: false` to all-off, so each switch disposes only its own occupant and a re-enable mounts it once.

### Invariants

- **One layer per source.** `overrideTokens` replaces wholesale per source id; never register a second source.
- **Both palette modes always travel together** (`{light, dark}`) — the runtime rejects a bare string.
- **`apply` must never fail web boot.** `apply()` wraps `applyInner` in try/catch and degrades through `reportFailure`; the same guard applies to per-preset registration, panel mounting, tool views and chat renderers.
- **One narration registrant.** `d0nj-narration` is registered only by this bundle, through `ctx.inject(['systemPrompt'], …)` so the row stays active in a profile without that service and picks it up when it appears.
- **Narration has one master switch.** `narration.enabled: false` skips both the prompt section and every chat mount. `intentLine: false` still registers the concurrency rule; only `intentLine` and `parallelReads` off together contribute no section.
- **Each chat occupant owns its disposer.** A flag turning off disposes only that mount, and turning it back on registers exactly one replacement.
- **Streaming is frame-paced and pair-safe.** `PacedText.take` drains `frameBudget(pending)` — a depth of `pending / 8`, at least 2, and never more than 64 characters in one frame — then cuts the result at `pairSafeLength`, so a surrogate pair never splits across frames. The reasoning body and the answer both render through it, and the answer is paced only while the step is running: a settled row paints its full text at once.
- **Reasoning stripping is incremental.** `StrippedText` carries the strip state plus a mark, so the assistant feeds only the new block text and rewinds to the mark for the one block still growing. A full rebuild happens only when the block list changes structurally, never on every tick.
- **Settled cards derive once.** `cardDataOf` caches `CardData` in a `WeakMap`, and only for `phase === 'result'`; a running card previews a raw tail and does no diff or lexer work, so hunks, line counts and code tokens are produced at settle time and reused for every re-render.
- **One ticker, one rAF.** Every `ElapsedSpan` subscribes to the single 200 ms interval in `elapsed.ts`, started by the first subscriber and cleared by the last, so N cards never mean N timers. `followTail` reads both rects and writes `scrollTop` inside one `requestAnimationFrame`, and coalesces repeat requests while a frame is pending.
- **Motion is one curve with an off switch.** Cards share `CARD_EASE` (`cubic-bezier(0.4, 0, 0.2, 1)`) at 200 ms; the tool card reveals earlier output through a disclosure that animates `grid-template-rows` from `0fr` to `1fr` and mounts its body only on first expand. Every animation and transition in `CSS` has a `prefers-reduced-motion: reduce` override, so reduced motion keeps the feature and drops the movement.
- **Typography is theme-owned.** The theme service stores families and sizes in its own `ui-theme` namespace, which the built-in Appearance rows edit. This document holds only overrides picked here: apply the difference from the theme's current state, never clear a family the document leaves empty, and skip typography entirely when its section did not change.
- **One path per write.** `form.mutate` with a path addresses the edited field; never rebuild a whole section from a possibly stale snapshot, or two quick edits can drop each other.
- **Runtime tokens follow the preset.** The composer surface and the send-button accent are painted with token names no preset defines, so `resolveCustomization` derives them from `bg-layer-1` and `brand-primary` (`RUNTIME_ALIASES`, plus a `color-mix` hover for the accent), and the user message bubble is tinted with `color-mix(in srgb, brand-primary 30%, bg-layer-1)` so it stays a surface of its own instead of collapsing into the page base; the tint is sized so every preset keeps a ratio of at least 1.2 against `bg-base` while the bubble label stays above the large-text floor. Otherwise these surfaces keep the built-in colours and stick out of every theme. The geometry layer also emits `--dsw-radius-xl` as `calc(20px + (var(--d0nj-radius-md, 8px) - 8px) * 1.25)` — a delta from the harness's stock 20 px, so the shipped radius of 8 leaves it untouched: shipped surfaces outside this bundle — attachments, plan review, the plugin manager, the goal input and others — read it as a plain `border-radius`, so the radius setting reaches them and they tighten with the preset.
- **Disposal via `ctx.effect`.** `theme.register`, `overrideTokens`, `form.subscribe`, and the slot registration all return disposers; `slots` returns no-op.
- `resolveCustomization` is lenient by warning, not by throwing: invalid colours/sizes/densities are dropped and surfaced in `warnings`.
- **Fonts come from our own mirror.** `HOSTED_FONTS` names families served by `cdn.jsdelivr.net/gh/d0nj/dsh-fonts@<tag>`; the tag is pinned in `CDN_BASE`, and a family is only loadable once the mirror carries it. Nothing is fetched from Google at runtime.
- **A stored family needs its stylesheet at boot.** The theme service restores families before any pick happens, so loading the mirror stylesheet only from the pick handler leaves a restart with the fallback stack. `refresh` re-requests every family in use on each pass; `loadHostedFont` is idempotent per page.
- **The diff card is ours.** `tool.call.toolview` is a keyed slot: claiming `write`/`edit`/`apply_patch` replaces the host view wholesale, and there is no decorate-in-place hook. The view renders from the same data the host had — settled `meta.diffs` hunks, or the tool arguments while running — and never imports `DiffBlock`.
- **The palette is the host's.** Token spans colour themselves with `var(--shiki-token-*)`, which the theme package installs globally and which flip with `body[data-ds-dark-theme]`. Reading colours from `theme.getTheme().tokens` does not work: those are surface aliases, empty on the builtin themes.
- **No highlighting dependency.** `scripts/stamp-client.mjs` only resolves relative modules, so a bare-specifier import of any highlighter fails the build. `src/highlight.ts` is first-party and covers the languages a code edit reaches.

## Browser-Half Constraints (non-negotiable)

`scripts/stamp-client.mjs` post-processes `dist/` after `tsc`; it is a regex rewriter, not a bundler.

- **Relative imports only.** Any import whose specifier doesn't start with `.` throws at build time. Harness client packages (`@deepseek-ai/dsh-client-ui-*`) are declared in `dsh.client.inject` and received via `ctx`, never imported.
- **No JSX, no transform.** Use `React.createElement` shims (`panel.ts`); React arrives through `useReact(react)` called by the generated envelope.
- **Services are structural, not imported** (`ThemeService`, `ConfigForm` interfaces in `src/client/index.ts`) so package internals can move.
- Output is wrapped as `window.__ModuleLoader__.load({ id: '@d0nj/dsh-ui-custom', factory })` → `dist/client/client.js`, which is what the `./client` export points at.
- `tsc` emits plain ESM; `dist/client/client.js` is generated. Never hand-edit it, and re-run `pnpm build` after editing anything under `src/client/`.

## Commands

```bash
pnpm --filter @d0nj/dsh-ui-custom build     # tsc -p tsconfig.build.json && node scripts/stamp-client.mjs
pnpm --filter @d0nj/dsh-ui-custom test      # pretest compile → dist-test/, then node --test
pnpm --filter @d0nj/dsh-ui-custom typecheck
pnpm --filter @d0nj/dsh-ui-custom check     # node --check dist/index.js dist/client/client.js dist/spec.js
cd packages/ui-custom && node --test dist-test/spec.test.js
```

`check` only validates syntax of the envelope. A client change needs `pnpm build` and a look at the emitted `dist/client/client.js`; it cannot be smoke-tested from Node.

## Tests

`node:test` + `node:assert/strict` over `dist-test/`. The theme suites:

- `src/spec.test.ts` — token catalog invariants, preset completeness, `geometryTokens`, `resolveCustomization` merge/override/warning behaviour, clamping/validation helpers, `planTypography` idempotence and emptiness rules, and **WCAG contrast ratios computed in-test** (body text on base and raised surfaces, secondary on base).
- `src/panel.test.ts` — preset gallery filtering (scheme, search, empty state), tile previews and pressed state, plus font-combobox keyboard/blur commit semantics.
- `src/client.test.ts` — drives `apply` over a stub theme service and settings form: a preset-only change writes no typography, an empty document never clears a theme font, only the role the user changed is written, a restored family gets its stylesheet re-requested, and the three tool keys are claimed.
- `src/hosted-fonts.test.ts` — mirror slugs, URLs, catalog helpers.
- `src/highlight.test.ts` — language detection, per-line token classification, block-comment and fence state carried across lines, and the invariant that a line reassembles from its tokens.
- `src/diff-model.test.ts` — hunk pairing and numbering, totals, `meta.diffs` validation, running-argument previews, path shortening.
- `src/toolview.test.ts` — drives `ToolDiffView` through a stub renderer: header, counts, status, palette variables, row tints, collapse, and the 400-row cap.

The narration wiring and its merged modules:

- `src/index.test.ts` — the Host prompt section: registered through the `systemPrompt` injection, nothing while `enabled` is off, the concurrency rule kept when `intentLine` is off, and the row staying inactive without the service.
- `src/client/chat/index.test.ts` — `flagsOf` over the nested and legacy flat shapes plus the master switch, and `registerChat` mounts, per-flag disposal, off/on single re-registration, and unload cleanup.
- `src/chat/narration/*.test.ts` — prompt text, frame pacing, tool narration catalog, envelope and ANSI handling, reasoning tokenisation, scroll-follow timing, line diff and the stateful lexer.
- `src/client/chat/*.test.ts` — the assistant, tool and context renderers through a recording `createElement` shim.

When adding a token or preset: add it to `spec.ts`, ensure the preset defines every `TOKEN_SPECS` name for both modes, and extend `spec.test.ts` if the invariant is new. Contrast assertions are the guard against unreadable defaults — keep them.

## Patch Config

`cordis.patch.yml` inserts one row, `id: ui-custom` (the settings namespace), with `basePreset: none`, `tokens: {}`, and `geometry: {radius: 8, density: comfortable}`. Typography is deliberately not shipped as a default: an empty family or an absent size means "keep whatever the built-in Appearance rows use", so a fresh install never fights them. The browser half reads that namespace via `configForms.get('ui-custom')`, so the row id and the `forms.get(...)` argument must stay in sync.

Narration defaults (`enabled`, the three renderer switches, `intentLine`, `parallelReads`, `intentWords`) come from the schema, so a profile written before the merge still validates. The retired standalone package registered the row id `narration`; this bundle is now the only registrant of the `d0nj-narration` prompt section, and old renderer toggles belong under `ui-custom.narration`.

## Deps

Peers: `@deepseek-ai/cordis ~4.1.0`, `@deepseek-ai/schemastery ~3.19.0` (mirrored in `devDependencies`). The client-side services are declared in `dsh.client.inject` (`dsh-client-ui-theme`, `-ui-settings`, `-ui-slots`) and resolved from the Host's runtime module table — they are not npm dependencies. `-ui-tool` is deliberately **not** declared: a manifest entry whose package row is absent blocks this bundle entirely, while `slots.inject('tool.call.toolview', …)` already waits for that slot's owner, so a missing tool package costs the diff card and never the theme. React is supplied by the loader.
