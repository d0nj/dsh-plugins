import type { Context } from '@deepseek-ai/cordis'
import { FsError, type FileSystem } from '@deepseek-ai/dsh-fs'
import {
  defineTool,
  ToolArgsError,
  type GenericCallView,
  type ReadResultView,
  type ToolDefinition,
  type ToolResult,
} from '@deepseek-ai/dsh-tools'

import { cancellable, loadNative } from '../native.js'

export const READ_LIMIT = 2000
export const READ_MAX_LINE_LENGTH = 2000
export const READ_MAX_BYTES = 50 * 1024

export interface ReadToolCaps {
  readonly limit: number
  readonly maxLineLength: number
  readonly maxBytes: number
}

export interface ReadToolDeps {
  readonly ctx: Context
  readonly fs: FileSystem
  readonly workdir: (signal: AbortSignal) => Promise<string>
  readonly caps: ReadToolCaps
  readonly summary?: { readonly minLines: number; readonly minBodyLines: number } | undefined
  readonly grammar?:
    | {
        readonly idForPath: (path: string) => string | undefined
        readonly ensure: (id: string, signal: AbortSignal) => Promise<{ installed: boolean; reason?: string }>
      }
    | undefined
  readonly timeoutMs: number
}

export type ElidedRange = { startLine: number; endLine: number; label: string }

export interface ReadValue {
  path: string
  offset: number
  lines: Array<{ number: number; text: string }>
  totalLines: number
  elided: ElidedRange[]
}

export interface ReadInput {
  filePath: string
  offset: number
  limit: number
  summarize: boolean
}

export interface ReadWindowOutcome {
  offset: number
  lines: Array<{ number: number; text: string }>
  totalLines: number
  truncatedByBytes?: true
  elided?: ElidedRange[]
}

export interface ReadMeta {
  path: string
  offset: number
  lines: Array<{ number: number; text: string }>
  totalLines: number
  lang?: string
}

const READ_ENVELOPE = /^<path>[^\n]*<\/path>\n<type>file<\/type>\n<content>\n([\s\S]*)\n<\/content>$/u

function parsePositiveInteger(value: number, name: string): number {
  if (!Number.isFinite(value) || !Number.isInteger(value) || value < 1) {
    throw new ToolArgsError([`${name} must be a positive integer`])
  }
  return value
}

export function parseReadArgs(
  args: { file_path: string; offset?: number; limit?: number; summarize?: boolean },
  maxLimit: number,
): ReadInput {
  if (args.file_path.trim().length === 0) throw new ToolArgsError(['file_path must be a non-empty string'])
  const offset = args.offset === undefined ? 1 : parsePositiveInteger(args.offset, 'offset')
  const limit = args.limit === undefined ? maxLimit : parsePositiveInteger(args.limit, 'limit')
  if (limit > maxLimit) throw new ToolArgsError([`limit must be less than or equal to ${maxLimit}`])
  return { filePath: args.file_path, offset, limit, summarize: args.summarize === true }
}

export function endLineOf(lines: ReadonlyArray<{ number: number }>, offset: number): number {
  return lines.at(-1)?.number ?? Math.max(0, offset - 1)
}

export function cappedByBytes(value: ReadValue, limit: number): boolean {
  return value.lines.length < limit && endLineOf(value.lines, value.offset) < value.totalLines
}

export function renderReadBody(
  lines: ReadonlyArray<{ number: number; text: string }>,
  elided: ReadonlyArray<ElidedRange>,
): string {
  if (elided.length === 0) return lines.map((line) => `${line.number}: ${line.text}`).join('\n')
  const rendered: string[] = []
  for (const line of lines) {
    const range = elided.find((entry) => line.number >= entry.startLine && line.number <= entry.endLine)
    if (range === undefined) {
      rendered.push(`${line.number}: ${line.text}`)
      continue
    }
    if (line.number === range.startLine) {
      rendered.push(`… +${range.endLine - range.startLine + 1} lines (${range.label})`)
    }
  }
  return rendered.join('\n')
}

export function formatReadOutput(displayPath: string, outcome: ReadWindowOutcome): string {
  const endLine = endLineOf(outcome.lines, outcome.offset)
  const footer = outcome.truncatedByBytes === true
    ? `(Output capped. Showing lines ${outcome.offset}-${endLine}. Use offset=${endLine + 1} to continue.)`
    : endLine < outcome.totalLines
      ? `(Showing lines ${outcome.offset}-${endLine} of ${outcome.totalLines}. Use offset=${endLine + 1} to continue.)`
      : `(End of file - total ${outcome.totalLines} lines)`
  const body = outcome.lines.length > 0
    ? `${renderReadBody(outcome.lines, outcome.elided ?? [])}\n\n${footer}`
    : footer
  return `<path>${displayPath}</path>\n<type>file</type>\n<content>\n${body}\n</content>`
}

function isFileTextLine(value: unknown): value is { number: number; text: string } {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const { number, text } = value as Record<string, unknown>
  return typeof number === 'number' && Number.isInteger(number) && number >= 1 && typeof text === 'string'
}

export function readMetaFromMeta(meta: unknown): ReadMeta | undefined {
  if (typeof meta !== 'object' || meta === null || Array.isArray(meta)) return undefined
  const { path, offset, lines, totalLines, lang } = meta as Record<string, unknown>
  if (typeof path !== 'string' || typeof offset !== 'number' || typeof totalLines !== 'number') return undefined
  if (!Number.isInteger(offset) || offset < 1) return undefined
  if (!Number.isInteger(totalLines) || totalLines < 0) return undefined
  if (!Array.isArray(lines) || !lines.every(isFileTextLine)) return undefined
  if (lang !== undefined && typeof lang !== 'string') return undefined
  let previous = offset - 1
  for (const { number } of lines) {
    if (number <= previous || number > totalLines) return undefined
    previous = number
  }
  return { path, offset, lines, totalLines, ...lang === undefined ? {} : { lang } }
}

export function createReadTool(deps: ReadToolDeps): ToolDefinition {
  return defineTool({
    name: 'read',
    description: 'Read a UTF-8 text file and return line-numbered content.',
    parameters: {
      file_path: { type: 'string', required: true, description: 'Path to read, resolved by the filesystem backend.' },
      offset: { type: 'number', description: '1-based first line to return. Defaults to 1.' },
      limit: { type: 'number', description: `Maximum number of lines to return. Defaults to ${deps.caps.limit}.` },
      summarize: {
        type: 'boolean',
        description: 'Replace the bodies of long functions with an elision marker so a large file stays readable in one call. Defaults to false.',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          path: { type: 'string', required: true },
          offset: { type: 'integer', required: true },
          lines: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                number: { type: 'integer', required: true },
                text: { type: 'string', required: true },
              },
            },
          },
          totalLines: { type: 'integer', required: true },
          elided: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                startLine: { type: 'integer', required: true },
                endLine: { type: 'integer', required: true },
                label: { type: 'string', required: true },
              },
            },
          },
        },
      },
      render: (args, value) => {
        const input = parseReadArgs(args, deps.caps.limit)
        return [{
          type: 'text',
          text: formatReadOutput(value.path, {
            offset: value.offset,
            lines: value.lines,
            totalLines: value.totalLines,
            elided: value.elided,
            ...(cappedByBytes(value, input.limit) ? { truncatedByBytes: true } : {}),
          }),
        }]
      },
      presentationMeta: (_args, value) => ({
        path: value.path,
        offset: value.offset,
        lines: value.lines.map(({ number, text }) => ({ number, text })),
        totalLines: value.totalLines,
      }),
    },
    timeoutMs: deps.timeoutMs,
    isConcurrencySafe: () => true,
    presentCall: (args): GenericCallView => {
      const { offset, limit } = args
      const first = offset ?? 1
      const window = limit !== undefined && limit > 0
        ? ` (${first} - ${first + limit - 1})`
        : offset !== undefined ? ` (from line ${offset})` : ''
      return {
        card: 'generic',
        title: `Read ${args.file_path}${window}`,
        kind: 'read',
        locations: [{ path: args.file_path, line: first }],
      }
    },
    presentResult(_args, result: ToolResult): ReadResultView | undefined {
      if (result.isError) return undefined
      const meta = readMetaFromMeta(result.meta)
      if (meta === undefined) return undefined
      const only = result.content.length === 1 ? result.content[0] : undefined
      const text = only?.type === 'text' ? only.text : undefined
      if (text === undefined) return undefined
      const body = READ_ENVELOPE.exec(text)?.[1]
      if (body === undefined) return undefined
      return {
        card: 'read',
        path: meta.path,
        offset: meta.offset,
        lines: meta.lines,
        totalLines: meta.totalLines,
        ...meta.lang === undefined ? {} : { lang: meta.lang },
        content: [{ type: 'text', text: body }],
      }
    },
    async execute(args, exec): Promise<ReadValue> {
      const input = parseReadArgs(args, deps.caps.limit)
      const cwd = await deps.workdir(exec.signal)
      const target = await deps.fs.resolve(input.filePath, { cwd, signal: exec.signal })
      const info = await deps.fs.stat(target, exec.signal)
      if (info === undefined) {
        deps.ctx.emit('fs/observed', target, { kind: 'absent' }, exec)
        throw new FsError(`cannot read "${target.displayPath}": not found`, 'FS_NOT_FOUND')
      }
      if (info.type !== 'file') {
        throw new FsError(`cannot read "${target.displayPath}": not a regular file`, 'FS_NOT_REGULAR_FILE')
      }
      const content = await deps.fs.readText(target, exec.signal)
      const window = await cancellable(exec.signal, (cancel) => loadNative().readWindow({
        content,
        offset: input.offset,
        limit: input.limit,
        maxLineLength: deps.caps.maxLineLength,
        maxBytes: deps.caps.maxBytes,
        cancel,
      }))
      const value: ReadValue = {
        path: deps.fs.processPath(target),
        offset: input.offset,
        lines: window.lines,
        totalLines: window.totalLines,
        elided: [],
      }
      if (deps.summary !== undefined && input.summarize && value.totalLines >= deps.summary.minLines) {
        const wasmId = deps.grammar?.idForPath(input.filePath)
        if (wasmId !== undefined) {
          const ready = await deps.grammar?.ensure(wasmId, exec.signal)
          if (ready?.installed !== true) {
            return value
          }
        }
        const summarized = await cancellable(exec.signal, (cancel) =>
          loadNative().summarizeCode({
            text: content,
            minBodyLines: deps.summary?.minBodyLines ?? 6,
            unfoldUntilLines: deps.summary?.minLines ?? 200,
            cancel,
            ...(wasmId === undefined ? { path: input.filePath } : { lang: wasmId }),
          }),
        )
        value.elided = summarized.segments
          .filter((segment) => segment.kind === 'elided')
          .map((segment) => ({ startLine: segment.startLine, endLine: segment.endLine, label: segment.label }))
      }
      if (!cappedByBytes(value, input.limit) && input.offset > value.totalLines
        && !(value.totalLines === 0 && input.offset === 1)) {
        throw new FsError(
          `offset ${input.offset} is out of range for "${target.displayPath}" (${value.totalLines} lines)`,
          'FS_NOT_FOUND',
        )
      }
      deps.ctx.emit('fs/observed', target, { kind: 'present', version: info.version }, exec)
      return value
    },
  })
}
