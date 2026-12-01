import { defineTool, ToolArgsError, type ToolDefinition } from '@deepseek-ai/dsh-tools'

import { formatGrep, matchesMeta, SPILL_FALLBACK, capMeta, type GrepMatch, type JsonMeta } from '../format.js'
import { cancellable, loadNative, type GrepResponse } from '../native.js'

export const GREP_MAX_MATCHES = 250
export const GREP_MAX_LINE_BYTES = 2000
export const META_MAX_BYTES = 65536

export interface GrepDeps {
  readonly workdir: (signal: AbortSignal) => Promise<string>
  readonly maxMatches: number
  readonly maxLineBytes: number
  readonly timeoutMs: number
}

export interface GrepValue {
  matches: GrepMatch[]
  total: number
}

const INCLUDE_NEGATED = 'include must be a positive glob filter; negated patterns ("!…") are not supported'
const INCLUDE_LIST = 'include must be one glob, not a comma-separated list (use {a,b} alternation instead)'

export function validateInclude(include: string | undefined): string | undefined {
  if (include === undefined || include.trim().length === 0) return undefined
  if (include.startsWith('!')) throw new ToolArgsError([INCLUDE_NEGATED])
  let depth = 0
  for (const character of include) {
    if (character === '{') depth += 1
    if (character === '}') depth = Math.max(0, depth - 1)
    if (character === ',' && depth === 0) throw new ToolArgsError([INCLUDE_LIST])
  }
  return include
}

export function grepValuesToMatches(response: GrepResponse): GrepMatch[] {
  return response.hits.map((hit) => ({ path: hit.path, lineNumber: hit.lineNumber, line: hit.line }))
}

export function createGrepTool(deps: GrepDeps): ToolDefinition {
  return defineTool({
    name: 'grep',
    description: `Search file contents with a ripgrep regular expression. Returns matching lines with line numbers, grouped by file. Returns up to ${deps.maxMatches} matches.`,
    parameters: {
      pattern: { type: 'string', required: true, description: 'Regular expression to search for (ripgrep syntax).' },
      path: {
        type: 'string',
        description: 'File or directory to search. Defaults to the session workspace; a relative path resolves against it.',
      },
      include: {
        type: 'string',
        description: 'One glob filter for which files to search (e.g. "*.ts", "*.{js,jsx}"). Not a list; negation is not supported.',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          matches: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                path: { type: 'string', required: true },
                lineNumber: { type: 'number', required: true },
                line: { type: 'string', required: true },
              },
            },
          },
          total: { type: 'number', required: true },
        },
      },
      render: (_args, value) => [{ type: 'text', text: formatGrep(value.matches, value.total, SPILL_FALLBACK) }],
      presentationMeta: (_args, value) => capMeta(matchesMeta(value.matches, value.total), META_MAX_BYTES) as JsonMeta,
    },
    timeoutMs: deps.timeoutMs,
    isConcurrencySafe: () => true,
    presentCall: (args) => ({
      card: 'generic',
      title: `Grep ${args.pattern}${args.path !== undefined ? ` in ${args.path}` : ''}${args.include !== undefined && args.include !== '' ? ` (${args.include})` : ''}`,
      kind: 'search',
      rawInput: args.pattern,
    }),
    presentResult: (_args, result) => {
      if (result.isError) return undefined
      const meta = result.meta as JsonMeta | undefined
      if (meta === undefined || meta.shape !== 'matches') return undefined
      return { card: 'search', shape: 'matches', files: meta.files, truncated: meta.truncated, total: meta.total }
    },
    async execute(args, exec): Promise<GrepValue> {
      const pattern = args.pattern
      if (pattern.trim().length === 0) throw new ToolArgsError(['pattern must be a non-empty string'])
      const given = args.path
      if (given !== undefined && given.trim().length === 0) throw new ToolArgsError(['path must be a non-empty string when given'])
      const include = validateInclude(args.include)
      const cwd = await deps.workdir(exec.signal)
      const response = await cancellable(exec.signal, (cancel) =>
        loadNative().grep({
          pattern,
          cwd,
          maxMatches: deps.maxMatches,
          maxLineBytes: deps.maxLineBytes,
          cancel,
          ...(given === undefined ? {} : { path: given }),
          ...(include === undefined ? {} : { include }),
        }),
      )
      return { matches: grepValuesToMatches(response), total: response.total }
    },
  })
}
