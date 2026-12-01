import { defineTool, ToolArgsError, type ToolDefinition } from '@deepseek-ai/dsh-tools'

import { capMeta, formatGlob, GLOB_SPILL_FALLBACK, pathsMeta, type JsonMeta } from '../format.js'
import { cancellable, loadNative } from '../native.js'

export const GLOB_MAX_RESULTS = 100
export const META_MAX_BYTES = 65536

export interface GlobDeps {
  readonly workdir: (signal: AbortSignal) => Promise<string>
  readonly maxResults: number
  readonly timeoutMs: number
}

export interface GlobValue {
  root: string
  paths: string[]
  total: number
}

export function createGlobTool(deps: GlobDeps): ToolDefinition {
  return defineTool({
    name: 'glob',
    description: `Find files, not directories, whose paths match a glob pattern, including hidden and ignored files. Returns up to ${deps.maxResults} paths in modification-time order; a larger result keeps the first paths.`,
    parameters: {
      pattern: {
        type: 'string',
        required: true,
        description:
          'Glob pattern to match file paths against (e.g. "**/*.ts", "src/**/*.test.js"). A pattern with no "/" matches the basename at any depth, so "*" and "*.ts" both search the whole tree; include a separator to anchor the depth.',
      },
      path: {
        type: 'string',
        description: 'Directory to search in. Defaults to the session workspace; a relative path resolves against it.',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          root: { type: 'string', required: true },
          paths: { type: 'array', required: true, items: { type: 'string' } },
          total: { type: 'number', required: true },
        },
      },
      render: (_args, value) => [{ type: 'text', text: formatGlob(value.paths, value.total, GLOB_SPILL_FALLBACK) }],
      presentationMeta: (_args, value) => capMeta(pathsMeta(value.paths, value.total), META_MAX_BYTES) as JsonMeta,
    },
    timeoutMs: deps.timeoutMs,
    isConcurrencySafe: () => true,
    presentCall: (args) => ({
      card: 'generic',
      title: `Glob ${args.pattern}${args.path !== undefined ? ` in ${args.path}` : ''}`,
      kind: 'search',
      rawInput: args.pattern,
    }),
    presentResult: (_args, result) => {
      if (result.isError) return undefined
      const meta = result.meta as JsonMeta | undefined
      if (meta === undefined || meta.shape !== 'paths') return undefined
      return { card: 'search', shape: 'paths', paths: meta.paths, truncated: meta.truncated, total: meta.total }
    },
    async execute(args, exec): Promise<GlobValue> {
      const pattern = args.pattern
      if (pattern.trim().length === 0) throw new ToolArgsError(['pattern must be a non-empty string'])
      const given = args.path
      if (given !== undefined && given.trim().length === 0) throw new ToolArgsError(['path must be a non-empty string when given'])
      const cwd = await deps.workdir(exec.signal)
      const response = await cancellable(exec.signal, (cancel) =>
        loadNative().glob({
          pattern,
          cwd,
          maxResults: deps.maxResults,
          cancel,
          ...(given === undefined ? {} : { path: given }),
        }),
      )
      return { root: response.root, paths: response.paths, total: response.total }
    },
  })
}
