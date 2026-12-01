import type { Context } from '@deepseek-ai/cordis'
import { FsError, type FileSystem } from '@deepseek-ai/dsh-fs'
import {
  defineTool,
  ToolArgsError,
  type DiffCallView,
  type DiffResultView,
  type FileDiff,
  type ToolDefinition,
  type ToolResult,
} from '@deepseek-ai/dsh-tools'

import type { SandboxExecutionPolicy } from '@deepseek-ai/dsh-sandbox'

import { cancellable, loadNative } from '../native.js'

export const DIFF_CONTEXT = 3

export interface EditToolDeps {
  readonly ctx: Context
  readonly fs: FileSystem
  readonly workdir: (signal: AbortSignal) => Promise<string>
  readonly policy?: ((exec: { readonly agent?: unknown }) => SandboxExecutionPolicy | undefined) | undefined
  readonly timeoutMs: number
}

export interface EditValue {
  path: string
  before: string
  after: string
}

export interface EditInput {
  filePath: string
  oldString: string
  newString: string
  replaceAll: boolean
}

export function parseEditArgs(
  args: { file_path: string; old_string: string; new_string: string; replace_all?: boolean },
): EditInput {
  if (args.file_path.trim().length === 0) throw new ToolArgsError(['file_path must be a non-empty string'])
  if (args.old_string.length === 0) throw new ToolArgsError(['old_string must be a non-empty string'])
  if (args.old_string === args.new_string) throw new ToolArgsError(['old_string and new_string must differ'])
  return {
    filePath: args.file_path,
    oldString: args.old_string,
    newString: args.new_string,
    replaceAll: args.replace_all ?? false,
  }
}

export function formatEditOutput(displayPath: string, replaceAll: boolean): string {
  return replaceAll
    ? `The file ${displayPath} has been updated. All occurrences were successfully replaced.`
    : `The file ${displayPath} has been updated successfully.`
}

export function appliedDiff(path: string, before: string, after: string): FileDiff[] {
  if (before === after) return []
  return loadNative()
    .diffHunks(before, after, DIFF_CONTEXT)
    .map((hunk) => ({ path, oldText: hunk.oldText, newText: hunk.newText }))
}

function isFileDiff(value: unknown): value is FileDiff {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const { path, oldText, newText } = value as Record<string, unknown>
  return typeof path === 'string'
    && (oldText === null || typeof oldText === 'string')
    && typeof newText === 'string'
}

export function diffsFromMeta(meta: unknown): FileDiff[] | undefined {
  if (typeof meta !== 'object' || meta === null || Array.isArray(meta)) return undefined
  const diffs = (meta as Record<string, unknown>).diffs
  if (!Array.isArray(diffs) || diffs.length === 0 || !diffs.every(isFileDiff)) return undefined
  return diffs
}

export function createEditTool(deps: EditToolDeps): ToolDefinition {
  return defineTool({
    name: 'edit',
    description: 'Edit an existing UTF-8 text file by replacing literal text.',
    parameters: {
      file_path: {
        type: 'string',
        required: true,
        description: 'Path to edit, resolved by the filesystem backend. '
          + 'Provide `file_path` before `old_string` and `new_string` in the arguments.',
      },
      old_string: { type: 'string', required: true, description: 'Literal text to replace.' },
      new_string: {
        type: 'string',
        required: true,
        description: 'Literal replacement text. Use an empty string to delete the match.',
      },
      replace_all: {
        type: 'boolean',
        description: 'Defaults to false; when false, old_string must appear exactly once.',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          path: { type: 'string', required: true },
          before: { type: 'string', required: true },
          after: { type: 'string', required: true },
        },
      },
      render: (args, value) => [{ type: 'text', text: formatEditOutput(value.path, args.replace_all ?? false) }],
      presentationMeta: (_args, value) => ({
        path: value.path,
        diffs: appliedDiff(value.path, value.before, value.after)
          .map(({ path, oldText, newText }) => ({ path, oldText, newText })),
      }),
    },
    timeoutMs: deps.timeoutMs,
    presentCall: (args): DiffCallView => ({
      card: 'diff',
      title: `Edit ${args.file_path}`,
      diffs: [{ path: args.file_path, oldText: args.old_string || null, newText: args.new_string }],
      locations: [{ path: args.file_path }],
    }),
    presentResult(args, result: ToolResult): DiffResultView | undefined {
      if (result.isError) return undefined
      const diffs = diffsFromMeta(result.meta)
      if (diffs === undefined) return undefined
      return { card: 'diff', title: `Edit ${args.file_path}`, diffs }
    },
    async execute(args, exec): Promise<EditValue> {
      const input = parseEditArgs(args)
      const cwd = await deps.workdir(exec.signal)
      const target = await deps.fs.resolve(input.filePath, { cwd, signal: exec.signal })
      const intent = await deps.ctx.waterfall('fs/edit-intent', target, exec, () => undefined)
      const stored = await deps.fs.readText(target, exec.signal)
      const outcome = await cancellable(exec.signal, (cancel) => loadNative().editContent({
        text: stored,
        oldString: input.oldString,
        newString: input.newString,
        replaceAll: input.replaceAll,
        cancel,
      }))
      if (outcome.outcome === 'notFound') {
        throw new FsError(`old_string was not found in "${target.displayPath}"`, 'FS_EDIT_NOT_FOUND')
      }
      if (outcome.outcome === 'ambiguous') {
        throw new FsError(
          `old_string matched ${outcome.replacements} times in "${target.displayPath}"; `
            + 'provide a more specific old_string or set replace_all to true',
          'FS_AMBIGUOUS_EDIT',
        )
      }
      const written = await deps.fs.writeText(
        target,
        outcome.content,
        intent === undefined ? undefined : { kind: 'replaceIfVersion', version: intent.version },
        exec.signal,
        deps.policy?.(exec),
      )
      deps.ctx.emit('fs/observed', target, { kind: 'present', version: written.version }, exec)
      return { path: deps.fs.processPath(target), before: written.before ?? stored, after: written.after }
    },
  })
}
