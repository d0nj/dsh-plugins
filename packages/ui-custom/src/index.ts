/**
 * Host half: the customization document and its validation.
 *
 * The plugin does no rendering and holds no state of its own on the Host. It
 * contributes one Config schema, which the profile stores and the browser half
 * reads through its settings namespace, so a choice made in the panel survives a
 * reload and a machine switch without this process tracking anything.
 *
 * `Config` is the contract; `resolve.ts` is the meaning. Keeping them apart means
 * the panel can preview a change with the same resolver the stored document
 * goes through, instead of reimplementing the merge rules in the browser.
 *
 * @module @d0nj/dsh-ui-custom
 */
import z from '@deepseek-ai/schemastery'
import type { Context, Volatile } from '@deepseek-ai/cordis'

import { DEFAULT_GEOMETRY, DENSITIES, FONT_SIZE_RANGES, PRESET_IDS, RADIUS_MAX, RADIUS_MIN } from './spec.js'
import { SECTION_NAME, SECTION_ORDER, buildNarrationSection } from './chat/narration/prompt.js'
import { switchesOf } from './chat/narration/switches.js'
import type { CustomizationDocument } from './resolve.js'

/** Cordis plugin name used by Loader diagnostics. */
export const name = 'ui-custom'

/** No services are required: this plugin only contributes configuration. */
export const inject = [] as const

/** One token override, with both palette modes required. */
const TokenModesConfig = z.object({
  light: z.string().description('Value used while the light palette is active.'),
  dark: z.string().description('Value used while the dark palette is active.'),
})

/** Font stacks and sizes. */
const TypographyConfig = z.object({
  textFontFamily: z
    .string()
    .description('Interface and body font stack. Empty keeps the built-in stack.'),
  codeFontFamily: z.string().description('Code font stack. Empty keeps the built-in stack.'),
  terminalFontFamily: z
    .string()
    .description('Sidebar terminal font stack. Empty keeps the built-in stack.'),
  fontSize: z
    .number()
    .step(1)
    .min(FONT_SIZE_RANGES.text.min)
    .max(FONT_SIZE_RANGES.text.max)
    .description('Conversation text size in px. Absent keeps whatever the theme already uses.'),
  codeFontSize: z
    .number()
    .step(1)
    .min(FONT_SIZE_RANGES.code.min)
    .max(FONT_SIZE_RANGES.code.max)
    .description('Code block size in px. Absent keeps whatever the theme already uses.'),
  terminalFontSize: z
    .number()
    .step(1)
    .min(FONT_SIZE_RANGES.terminal.min)
    .max(FONT_SIZE_RANGES.terminal.max)
    .description('Sidebar terminal size in px. Absent keeps whatever the theme already uses.'),
})

/** Corner radius and spacing density. */
const GeometryConfig = z.object({
  radius: z
    .number()
    .step(1)
    .min(RADIUS_MIN)
    .max(RADIUS_MAX)
    .default(DEFAULT_GEOMETRY.radius)
    .description('Corner radius in px.'),
  density: z
    .union([z.const('compact'), z.const('comfortable'), z.const('spacious')])
    .default(DEFAULT_GEOMETRY.density)
    .description('Spacing density.'),
})

const NarrationConfig = z.object({
  enabled: z
    .boolean()
    .default(true)
    .description('Master switch for narration. Off skips the prompt section and every chat renderer.'),
  liveReasoning: z
    .boolean()
    .default(true)
    .description(
      'Replace the assistant row with the live narration renderer. Off restores the shipped row, including its message actions and inline images.',
    ),
  verboseTools: z
    .boolean()
    .default(true)
    .description(
      'Render every tool call with its arguments and full output inline. Off restores the shipped tool rows and their per-tool views.',
    ),
  contextCards: z
    .boolean()
    .default(true)
    .description(
      'Render injected and recalled context as a framed card with a two-line preview. Off restores the shipped disclosure row.',
    ),
  intentLine: z
    .boolean()
    .default(true)
    .description('Require one sentence of intent in the same message as every tool call.'),
  parallelReads: z
    .boolean()
    .default(true)
    .description('Ask for independent read-only calls to be batched into one message.'),
  intentWords: z
    .number()
    .step(1)
    .min(8)
    .max(60)
    .default(24)
    .description('Upper bound on the intent sentence, in words.'),
})

/**
 * The plugin's config: one customization document.
 *
 * `basePreset` accepts any preset id or `none`. The resolver reports an unknown
 * id as a warning rather than failing validation, because a stored document
 * naming a preset from a newer version must not stop the plugin mounting.
 */
// Typed as the schema base so the emitted declaration stays portable: the fully
// inferred type of a z.object chain names cosmokit through a pnpm store path.
export const Config: ReturnType<typeof z.object> = z.object({
  basePreset: z
    .union([z.const('none'), ...PRESET_IDS.map((id) => z.const(id))])
    .default('none')
    .volatile()
    .description(`Preset to build on: one of ${PRESET_IDS.join(', ')}, or none.`),
  tokens: z
    .dict(TokenModesConfig)
    .volatile()
    .description('Per-token overrides applied over the preset, keyed by CSS custom property name.'),
  typography: TypographyConfig.volatile(),
  geometry: GeometryConfig.volatile(),
  narration: NarrationConfig.volatile(),
})

/**
 * The parsed shape of this plugin's config.
 *
 * Each field is volatile in the schema, so the Host hands `apply` a Volatile
 * reference rather than a plain value; {@link toDocument} unwraps either form.
 */
export interface PluginConfig {
  basePreset?: string
  tokens?: Record<string, { light: string; dark: string }>
  typography?: {
    textFontFamily?: string
    codeFontFamily?: string
    terminalFontFamily?: string
    fontSize?: number
    codeFontSize?: number
    terminalFontSize?: number
  }
  geometry?: { radius?: number; density?: 'compact' | 'comfortable' | 'spacious' }
  narration?: {
    enabled?: boolean
    liveReasoning?: boolean
    verboseTools?: boolean
    contextCards?: boolean
    intentLine?: boolean
    parallelReads?: boolean
    intentWords?: number
  }
}

/**
 * Project a stored config into a complete customization document.
 *
 * The schema defaults every field, but a config read back from a partially
 * written document may still be missing sections, so this fills them once here
 * rather than at each use site.
 * @param config - the config handed to `apply`.
 * @returns a complete document.
 */
export function toDocument(input: unknown): CustomizationDocument {
  const config = (input ?? {}) as PluginConfig
  const geometry = unwrap(config.geometry)
  const typography = unwrap(config.typography)
  const density = geometry?.density
  return {
    basePreset: unwrap(config.basePreset) ?? 'none',
    tokens: unwrap(config.tokens) ?? {},
    typography: {
      textFontFamily: typography?.textFontFamily ?? '',
      codeFontFamily: typography?.codeFontFamily ?? '',
      terminalFontFamily: typography?.terminalFontFamily ?? '',
      ...(typography?.fontSize === undefined ? {} : { fontSize: typography.fontSize }),
      ...(typography?.codeFontSize === undefined ? {} : { codeFontSize: typography.codeFontSize }),
      ...(typography?.terminalFontSize === undefined ? {} : { terminalFontSize: typography.terminalFontSize }),
    },
    geometry: {
      radius: geometry?.radius ?? DEFAULT_GEOMETRY.radius,
      density: density !== undefined && (DENSITIES as readonly string[]).includes(density)
        ? density
        : DEFAULT_GEOMETRY.density,
    },
  }
}

function unwrap<T>(value: Volatile<T | undefined> | T | undefined): T | undefined {
  if (value !== null && typeof value === 'object' && 'get' in value) {
    return (value as Volatile<T | undefined>).get() as T | undefined
  }
  return value as T | undefined
}

interface PromptSection {
  readonly name: string
  readonly order: number
  readonly text: string
}

interface PromptService {
  section(section: PromptSection): () => void
}

/**
 * Host plugin body.
 *
 * Registers the narration prompt section; the browser half owns the theme
 * layer and fonts, and the settings service owns persistence.
 */
export function apply(ctx: Context, config: PluginConfig): () => void {
  const switches = switchesOf({ ...config, narration: unwrap(config.narration) })
  if (switches.enabled === false) return () => {}
  const text = buildNarrationSection({
    intentLine: switches.intentLine ?? true,
    parallelReads: switches.parallelReads ?? true,
    intentWords: switches.intentWords ?? 24,
  })
  if (text === null) return () => {}
  const fiber = ctx.inject(['systemPrompt'], (scoped) => {
    const prompt = (scoped as unknown as { systemPrompt: PromptService }).systemPrompt
    return prompt.section({ name: SECTION_NAME, order: SECTION_ORDER, text })
  })
  return () => {
    void fiber.dispose()
  }
}

export { PRESETS, TOKEN_SPECS, TOKEN_GROUPS, PRESET_IDS } from './spec.js'
export { resolveCustomization } from './resolve.js'
export type { CustomizationDocument, ResolvedCustomization } from './resolve.js'