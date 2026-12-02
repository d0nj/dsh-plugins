import z from '@deepseek-ai/schemastery'

import { DEFAULT_SUB_CALL_TIMEOUT_MS } from './dispatch.js'

export const CATALOG_MODES = ['hybrid', 'full', 'search'] as const

export type CatalogMode = (typeof CATALOG_MODES)[number]

export const INTERACTION_TOOLS = ['ask_user_question', 'skill', 'subagent', 'subagent_fork'] as const

export interface CatalogPreset {
  readonly mode: CatalogMode
  readonly direct: readonly string[]
  readonly pinned: readonly string[]
}

export const PRESETS = {
  balanced: { mode: 'hybrid', direct: INTERACTION_TOOLS, pinned: [] },
  all: { mode: 'full', direct: INTERACTION_TOOLS, pinned: [] },
} as const satisfies Record<string, CatalogPreset>

export const PRESET_IDS = ['balanced', 'all'] as const

export type PresetId = (typeof PRESET_IDS)[number]

export function isPresetId(value: string): value is PresetId {
  return (PRESET_IDS as readonly string[]).includes(value)
}

export interface PluginConfig {
  preset: PresetId
  mode: CatalogMode
  pinned: string[]
  direct: string[]
  exclude: string[]
  maxInlineBytes: number
  maxResultChars: number
  maxProgramChars: number
  timeoutMs: number
  subCallTimeoutMs: number
  maxSubCallsPerMinute: number
  maxParallelSubCalls: number
  allowAmbientAccess: boolean
}

export interface ResolvedSettings extends Omit<PluginConfig, 'subCallTimeoutMs'> {
  readonly subCallTimeoutMs: number | null
}

export const Config: z<Partial<PluginConfig>, PluginConfig> = z.object({
  preset: z
    .union(PRESET_IDS.map(value => z.const(value)))
    .default('balanced')
    .description('Routing and rendering preset: `balanced` keeps the configured `mode`, `direct` and `pinned`, `all` overrides them with the all-in routing and inlines as much of the catalog as the byte budget allows.'),
  mode: z
    .union(CATALOG_MODES.map(value => z.const(value)))
    .default('hybrid')
    .description('How much of the tool catalog is inlined: detail blocks for direct and pinned tools plus a capability index, detail blocks for every tool while the reserve allows with index lines for the rest, or a search-only census.'),
  pinned: z.array(z.string()).default([]).description('Tool names whose full signature is inlined first; budget pressure can still demote one to an index line.'),
  direct: z
    .array(z.string())
    .default([...INTERACTION_TOOLS])
    .description('Tool names that stay directly callable; programs can also call them.'),
  exclude: z.array(z.string()).default([]).description('Tool names that programs may not call.'),
  maxInlineBytes: z
    .natural()
    .default(24_000)
    .description('UTF-8 byte budget shared by detail blocks and index lines; a tool that cannot fit even as an index line is omitted and reported.'),
  maxResultChars: z.natural().default(50_000).description('Character budget for the rendered program result.'),
  maxProgramChars: z.natural().default(65_536).description('Program size limit, checked before the runtime starts.'),
  timeoutMs: z
    .natural()
    .min(1)
    .max(600_000)
    .default(120_000)
    .description('Program timeout forwarded to the runtime.'),
  subCallTimeoutMs: z
    .natural()
    .default(DEFAULT_SUB_CALL_TIMEOUT_MS)
    .description('Positive integer deadline for each nested tool call in milliseconds, never longer than the program timeout; 0 disables the per-call deadline.'),
  maxSubCallsPerMinute: z.natural().min(1).default(1_024).description('Nested tool-call attempts allowed per minute of the resolved timeout.'),
  maxParallelSubCalls: z.natural().min(1).default(10).description('Maximum overlapping nested tool calls per program.'),
  allowAmbientAccess: z
    .boolean()
    .default(false)
    .description('Let a program import modules and reach the filesystem, the network and the process directly by skipping the static gate that refuses those constructs before the program starts; a direct write then bypasses approval, the durable dispatch record and the diff, so disabling the gate is unsafe.'),
})

export interface SettingsIssues {
  readonly warn: (message: string) => void
}

const SCHEMA_DEFAULTS: PluginConfig = Config({})

export function resolveSettings(config: PluginConfig, issues: SettingsIssues, raw?: Partial<PluginConfig>): ResolvedSettings {
  const configured = applyPreset(config, raw ?? config, issues)
  const direct = unique(configured.direct)
  const pinned = unique(configured.pinned)
  const exclude = unique(configured.exclude).filter(name => !direct.includes(name))
  for (const name of direct) {
    if (name === 'run_code') issues.warn('`run_code` cannot be listed in direct: it is the program transport.')
    if (configured.exclude.includes(name)) issues.warn(`direct tool "${name}" is also excluded; direct wins, so programs may still call it.`)
  }
  for (const name of pinned) {
    if (exclude.includes(name)) issues.warn(`pinned tool "${name}" is also excluded; the exclusion wins.`)
  }
  if (configured.mode === 'search' && pinned.length > 0) {
    issues.warn('pinned tools are ignored in search mode: no signature is inlined.')
  }
  return {
    ...configured,
    subCallTimeoutMs: resolveSubCallTimeout(configured.subCallTimeoutMs, configured.timeoutMs, issues),
    direct: direct.filter(name => name !== 'run_code'),
    exclude,
    pinned: pinned.filter(name => !exclude.includes(name)),
  }
}

function applyPreset(config: PluginConfig, supplied: Partial<PluginConfig>, issues: SettingsIssues): PluginConfig {
  const preset = PRESETS[config.preset]
  if (!presetChangesRouting(preset)) return config
  warnSuperseded(config.preset, supplied, preset, issues)
  return { ...config, mode: preset.mode, direct: [...preset.direct], pinned: [...preset.pinned] }
}

function presetChangesRouting(preset: CatalogPreset): boolean {
  return preset.mode !== SCHEMA_DEFAULTS.mode || !sameNames(preset.direct, SCHEMA_DEFAULTS.direct) || !sameNames(preset.pinned, SCHEMA_DEFAULTS.pinned)
}

function warnSuperseded(id: PresetId, supplied: Partial<PluginConfig>, preset: CatalogPreset, issues: SettingsIssues): void {
  const prefix = `preset "${id}" supersedes`
  if (supplied.mode !== undefined && supplied.mode !== preset.mode) issues.warn(`${prefix} mode "${supplied.mode}"; the preset wins.`)
  if (supplied.direct !== undefined && !sameNames(supplied.direct, preset.direct)) issues.warn(`${prefix} direct ${quotedNames(supplied.direct)}; the preset wins.`)
  if (supplied.pinned !== undefined && !sameNames(supplied.pinned, preset.pinned)) issues.warn(`${prefix} pinned ${quotedNames(supplied.pinned)}; the preset wins.`)
}

function quotedNames(names: readonly string[]): string {
  return `[${names.map(name => JSON.stringify(name)).join(', ')}]`
}

function sameNames(left: readonly string[], right: readonly string[]): boolean {
  const names = new Set(left)
  return names.size === new Set(right).size && [...names].every(name => right.includes(name))
}

export function programConfig(settings: ResolvedSettings): PluginConfig {
  return { ...settings, subCallTimeoutMs: settings.subCallTimeoutMs ?? 0 }
}

function resolveSubCallTimeout(value: number, programTimeoutMs: number, issues: SettingsIssues): number | null {
  if (value === 0) return null
  if (Number.isInteger(value) && value > 0) return Math.min(value, programTimeoutMs)
  return Math.min(defaultSubCallTimeout(value, issues), programTimeoutMs)
}

function defaultSubCallTimeout(value: number, issues: SettingsIssues): number {
  issues.warn(`subCallTimeoutMs ${value} is not a positive integer; using ${DEFAULT_SUB_CALL_TIMEOUT_MS}ms.`)
  return DEFAULT_SUB_CALL_TIMEOUT_MS
}

function unique(values: readonly string[]): string[] {
  return [...new Set(values)]
}
