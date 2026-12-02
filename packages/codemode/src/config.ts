import z from '@deepseek-ai/schemastery'

import { DEFAULT_SUB_CALL_TIMEOUT_MS } from './dispatch.js'

export const CATALOG_MODES = ['hybrid', 'full', 'search'] as const

export type CatalogMode = (typeof CATALOG_MODES)[number]

export interface PluginConfig {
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
}

export interface ResolvedSettings extends Omit<PluginConfig, 'subCallTimeoutMs'> {
  readonly subCallTimeoutMs: number | null
}

export const Config: z<Partial<PluginConfig>, PluginConfig> = z.object({
  mode: z
    .union(CATALOG_MODES.map(value => z.const(value)))
    .default('hybrid')
    .description('How much of the tool catalog is inlined: a budgeted capability index plus full blocks for direct and pinned tools, every full block, or a search-only census.'),
  pinned: z.array(z.string()).default([]).description('Tool names whose full signature is inlined first; budget pressure can still demote one to an index line.'),
  direct: z
    .array(z.string())
    .default(['ask_user_question', 'skill', 'subagent', 'subagent_fork'])
    .description('Tool names that stay directly callable instead of being reached through `run_code`.'),
  exclude: z.array(z.string()).default([]).description('Tool names that programs may not call.'),
  maxInlineBytes: z
    .natural()
    .default(24_000)
    .description('UTF-8 byte budget shared by inlined blocks and index lines; entries over budget are omitted and reported.'),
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
})

export interface SettingsIssues {
  readonly warn: (message: string) => void
}

export function resolveSettings(config: PluginConfig, issues: SettingsIssues): ResolvedSettings {
  const direct = unique(config.direct)
  const pinned = unique(config.pinned)
  const exclude = unique(config.exclude).filter(name => !direct.includes(name))
  for (const name of direct) {
    if (name === 'run_code') issues.warn('`run_code` cannot be listed in direct: it is the program transport.')
    if (config.exclude.includes(name)) issues.warn(`direct tool "${name}" is also excluded; direct wins, so programs may still call it.`)
  }
  for (const name of pinned) {
    if (exclude.includes(name)) issues.warn(`pinned tool "${name}" is also excluded; the exclusion wins.`)
  }
  if (config.mode === 'search' && pinned.length > 0) {
    issues.warn('pinned tools are ignored in search mode: no signature is inlined.')
  }
  return {
    ...config,
    subCallTimeoutMs: resolveSubCallTimeout(config.subCallTimeoutMs, config.timeoutMs, issues),
    direct: direct.filter(name => name !== 'run_code'),
    exclude,
    pinned: pinned.filter(name => !exclude.includes(name)),
  }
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
