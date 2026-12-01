# @d0nj/dsh-ui-custom

Theme presets, colour tokens, typography, and geometry for the DeepSeek Harness Web UI, edited live from a **Theme Studio** panel in Settings — plus the chat narration features folded in from the retired `@d0nj/dsh-narration` package: a system-prompt rule for one-sentence intent, and replacement renderers for the assistant step, verbose tool calls and context cards.

## Why

The Harness ships one palette per mode. Restyling it otherwise means editing CSS that the next upgrade overwrites. This bundle registers complete themes through the existing `ctx.theme` seam and keeps your overrides in profile config, so a choice survives reloads, upgrades, and machine switches.

## What you get

- **30 presets**, each defined for both light and dark, grouped by the mode it opens in.
  - *Night* — Midnight, High contrast, Dracula, Nord, Catppuccin Mocha, Gruvbox, One Dark, Solarized, Rosé Pine, Tokyo Night, Ayu Dark, GitHub Dark, Monokai, Mono, Kanagawa, Everforest, Night Owl, Material Palenight, Synthwave '84, Cobalt2, Zenburn.
  - *Daylight* — Paper, Geist, GitHub Light, One Light, Gruvbox Light, Tokyo Night Day, Solarized Light, Rosé Pine Dawn, Catppuccin Latte.
- **14 colour tokens** — surfaces, borders, text, brand, and state colours — each overridable per mode.
- **Typography** per role: interface/body, code, and the sidebar terminal, including 40 font families. A family is an optional override; an empty one keeps whatever the built-in Appearance row uses. Sizes are optional the same way.
- **Geometry**: corner radius (0–24 px), which reaches this bundle's own cards and the user message bubble, plus spacing density (compact, comfortable, spacious). The radius also reaches the shipped surfaces that read `--dsw-radius-xl`.
- **Highlighted edit diffs**: the `write`, `edit` and `apply_patch` cards render through this bundle's own view. Added and removed rows keep the host's line tint, the code is tokenised by a small offline lexer, and every colour comes from the same `--shiki-*` variables the app's fenced code uses, so switching theme recolours the diff too.
- **Chat narration**: the assistant step renders as it happens — frame-paced streaming reasoning, tool calls whose arguments are still being generated, elapsed time and throughput; every tool call renders its arguments and full output inline; and injected/recalled context shows as a framed card with a two-line preview. Each renderer can be switched off individually and the shipped row comes back.
- **Narration prompt contract**: the Host registers a system-prompt section asking for one sentence of intent before every tool call and for independent read-only calls to be batched into one message.
- **Theme Studio** panel with a searchable preset gallery, All/Dark/Light filtering, live mini previews, and per-token editing — changes apply without a restart.

## Install

```bash
pnpm install
pnpm --filter @d0nj/dsh-ui-custom build
```

Then install the package directory into a profile with the `plugin_manager` tool. The bundle patch inserts one row, `ui-custom`, which is also the settings namespace the panel reads.

A browser-half change needs `pnpm build` and a page reload; the Host runs in-process, so a Host-side change needs a Harness restart.

## Configure

The stored document is the config for the `ui-custom` row:

```yaml
- id: ui-custom
  name: '@d0nj/dsh-ui-custom'
  config:
    basePreset: nord
    tokens:
      --dsw-alias-bg-base:
        light: '#fafafa'
        dark: '#111318'
    typography:
      textFontFamily: 'Inter, system-ui, sans-serif'
      codeFontFamily: 'JetBrains Mono, monospace'
      fontSize: 14
      codeFontSize: 12
      terminalFontSize: 13
    geometry:
      radius: 8
      density: comfortable
    narration:
      enabled: true
      intentLine: true
      parallelReads: true
      intentWords: 24
```

| Field | Default | Meaning |
|---|---|---|
| `basePreset` | `none` | Preset to build on, or `none` for the shipped theme |
| `tokens` | `{}` | Per-token overrides applied over the preset, keyed by CSS custom property |
| `typography` | none | Font overrides per role; an empty family keeps the built-in stack |
| `typography.fontSize` | none | Conversation text size in px; absent keeps the theme's size |
| `typography.codeFontSize` | none | Code block size in px; absent keeps the theme's size |
| `typography.terminalFontSize` | none | Sidebar terminal size in px; absent keeps the theme's size |
| `geometry.radius` | `8` | Corner radius in px, 0–24 |
| `geometry.density` | `comfortable` | Spacing scale: `compact`, `comfortable`, `spacious` |
| `narration.enabled` | `true` | Master switch: `false` skips the prompt section **and** every chat renderer, restoring the shipped rows |
| `narration.liveReasoning` | `true` | Live assistant-step renderer; off restores the shipped row with its actions and inline images |
| `narration.verboseTools` | `true` | Verbose tool-call renderer; off restores the shipped tool rows |
| `narration.contextCards` | `true` | Context injection/recall card; off restores the shipped disclosure row |
| `narration.intentLine` | `true` | Prompt rule for one sentence of intent before every tool call; off keeps only the parallel-reads rule |
| `narration.parallelReads` | `true` | Prompt rule asking for independent read-only calls in one message |
| `narration.intentWords` | `24` | Upper bound on the intent sentence, in words (8–60) |

The prompt rules — `enabled`, `intentLine`, `parallelReads`, `intentWords` — are read by the Host, so a change to them takes effect after a Harness restart, while the renderer flags (`liveReasoning`, `verboseTools`, `contextCards`) apply live.

Every token override must set **both** `light` and `dark`. A token defined for one mode alone goes illegible when the palette flips, so the schema rejects it rather than trusting each caller to remember.

**Migrating from `@d0nj/dsh-narration`:** that package is retired; move any values from its old `narration` row into `narration` under this bundle's `ui-custom` row.

## Behaviour worth knowing

- **Presets are real themes.** Each registers through `ctx.theme` with its own id. A preset id already taken by another bundle is reported and skipped, never fatal.
- **Overrides are one layer.** The panel writes a single `overrideTokens` layer, replaced wholesale on each change, so restyling never accumulates stale tokens.
- **The user bubble is themed.** The composer and the send-button accent use token names no preset defines, so they are derived from the preset's `bg-layer-1` and `brand-primary`; the user bubble is that surface tinted with the brand, which keeps it a surface of its own in themes whose raised layer matches the page. The bubble also follows the radius setting, which is published as `--dsw-radius-xl` — a delta from the harness's stock 20 px, so the shipped radius of 8 changes nothing; shipped surfaces — attachments, plan review, the plugin manager, the goal input — read that token as a plain `border-radius`, so they tighten with the theme instead of keeping a fixed corner.
- **Typography is theme-owned.** Families and sizes live in the theme service's own settings namespace, which the built-in Appearance rows edit too. This document holds only the overrides that were picked here: the plugin applies the difference once, never clears a font this document leaves empty, and leaves typography alone when a preset, token, or geometry value changes. Switching presets cannot reset a font.
- **Writes address one field.** Every panel action writes the single path it edits, so a font change cannot drop a colour, and two quick edits cannot overwrite each other.
- **Bad input warns, it does not throw.** An unknown preset, an implausible colour, or an out-of-range size is dropped and surfaced in the panel's warnings; the plugin always mounts.
- **A hosted family survives a restart.** The mirror stylesheet is requested when the family is picked and again for every family the theme reports at boot, so a stored pick renders instead of falling back to the system stack.
- **Shipped presets clear WCAG AA** for body and secondary text against their own base surface, and for body text on raised surfaces, in both modes. The tests compute the contrast ratios rather than asserting a hand-checked number.
- **Narration is one contract with one owner.** This bundle is the only registrant of the `d0nj-narration` prompt section, and it reaches the `systemPrompt` service through a scoped injection, so the row stays active in a profile that does not provide it yet. `narration.enabled: false` skips the section and every chat renderer; each renderer switch restores exactly the shipped occupant, and turning one back on registers a single replacement. With `narration.intentLine: false` the batched-reads rule is still told to the model; only both prompt rules off contribute no section.
- **Motion answers reduced motion.** Cards enter on one easing curve at 200 ms, and the tool card opens its earlier output through a disclosure that slides the hidden body in and mounts it on first expand rather than up front. Every animation and transition has a `prefers-reduced-motion: reduce` override, so a reduced-motion setting keeps the feature and drops the movement.

## Tests

```bash
pnpm test
```

Catalog invariants, preset completeness across every token and both modes, resolver merge and override order, clamping and colour validation, the typography plan that keeps a preset switch away from fonts, the panel's selector and combobox behaviour, the narration prompt sentence, the narration switches (master switch, per-flag disposal, off/on, nested and legacy flat config shapes), the chat renderers' trees, and the contrast checks above. No network, no browser.

## Deps

Peers: `@deepseek-ai/cordis ~4.1.0` and `@deepseek-ai/schemastery ~3.19.0`. The browser services (`dsh-client-ui-theme`, `-ui-settings`, `-ui-slots`) are supplied by the Host's runtime module table and are not npm dependencies; the tool-card slot is picked up from whichever package owns it, so this bundle still activates if that package is missing. React arrives from the loader. The lexer and the diff model are first-party code: no highlighting library is bundled.
