export interface NarrationSwitches {
  readonly enabled?: boolean
  readonly liveReasoning?: boolean
  readonly verboseTools?: boolean
  readonly contextCards?: boolean
  readonly intentLine?: boolean
  readonly parallelReads?: boolean
  readonly intentWords?: number
}

export function switchesOf(value: unknown): NarrationSwitches {
  if (value === null || typeof value !== 'object') return {}
  const record = value as NarrationSwitches & { readonly narration?: unknown }
  const nested = record.narration
  return nested !== null && typeof nested === 'object' ? (nested as NarrationSwitches) : record
}
