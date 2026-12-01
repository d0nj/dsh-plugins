import type { Context } from '@deepseek-ai/cordis'
import type { FileSystem } from '@deepseek-ai/dsh-fs'
import type { FileDiff } from '@deepseek-ai/dsh-tools'
import { defineTool, ToolArgsError, type ToolDefinition } from '@deepseek-ai/dsh-tools'

import type { SandboxExecutionPolicy } from '@deepseek-ai/dsh-sandbox'

import { loadNative } from '../native.js'

export const DIFF_CONTEXT = 3

export interface WriteToolDeps {
  readonly ctx: Context
  readonly fs: FileSystem
  readonly workdir: (signal: AbortSignal) => Promise<string>
  readonly policy?: ((exec: { readonly agent?: unknown }) => SandboxExecutionPolicy | undefined) | undefined
  readonly timeoutMs: number
}

export interface WriteValue {
  path: string
  operation: 'create' | 'update'
  before: string | null
  after: string
}

export function hunkDiffs(path: string, before: string | null, after: string): FileDiff[] {
  if (before === null || before === after) return []
  const hunks = loadNative().diffHunks(before, after, DIFF_CONTEXT)
  return hunks.map((hunk) => ({ path, oldText: hunk.oldText, newText: hunk.newText }))
}

export function formatWriteOutput(operation: 'create' | 'update'): string {
  return `<path>__PATH__</path>\n<type>file</type>\n<content>\n${operation === 'create' ? 'Created' : 'Updated'} file\n</content>`
}

export function createWriteTool(deps: WriteToolDeps): ToolDefinition {
  return defineTool({
    name: 'write',
    description: 'Write a UTF-8 text file, creating it or replacing its whole contents. Read a file before overwriting it.',
    parameters: {
      file_path: {
        type: 'string',
        required: true,
        description: 'Path to write, resolved by the filesystem backend. Provide `file_path` before `content` in the arguments.',
      },
      content: { type: 'string', required: true, description: 'Full UTF-8 text content to write.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          path: { type: 'string', required: true },
          operation: { type: 'string', required: true, enum: ['create', 'update'] },
          before: { oneOf: [{ type: 'string' }, { type: 'null' }], required: true },
          after: { type: 'string', required: true },
        },
      },
      render: (_args, value) => [
        {
          type: 'text',
          text: formatWriteOutput(value.operation).replace('__PATH__', value.path),
        },
      ],
      presentationMeta: (_args, value) => ({
        operation: value.operation,
        path: value.path,
        diffs: hunkDiffs(value.path, value.before, value.after).map((diff) => ({
          path: diff.path,
          oldText: diff.oldText,
          newText: diff.newText,
        })),
      }),
    },
    timeoutMs: deps.timeoutMs,
    presentCall: (args) => ({
      card: 'diff',
      title: `Write ${args.file_path}`,
      diffs: [{ path: args.file_path, oldText: null, newText: args.content }],
      locations: [{ path: args.file_path }],
    }),
    presentResult(args, result) {
      if (result.isError) return undefined
      const meta = result.meta as Record<string, unknown> | undefined
      const diffs = meta?.diffs
      if (!Array.isArray(diffs)) {
        return { card: 'diff', title: `Write ${args.file_path}`, diffs: [{ path: args.file_path, oldText: null, newText: args.content }] }
      }
      return { card: 'diff', title: `Write ${args.file_path}`, diffs: diffs as FileDiff[] }
    },
    async execute(args, exec): Promise<WriteValue> {
      if (args.file_path.trim().length === 0) throw new ToolArgsError(['file_path must be a non-empty string'])
      const cwd = await deps.workdir(exec.signal)
      const target = await deps.fs.resolve(args.file_path, { cwd, signal: exec.signal })
      const intent = await deps.ctx.waterfall('fs/write-intent', target, exec, () => undefined)
      const written = await deps.fs.writeText(target, args.content, intent, exec.signal, deps.policy?.(exec))
      deps.ctx.emit('fs/observed', target, { kind: 'present', version: written.version }, exec)
      return {
        path: deps.fs.processPath(target),
        operation: written.operation,
        before: written.before ?? null,
        after: written.after,
      }
    },
  })
}
