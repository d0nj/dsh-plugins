import { compactOutput, normalizeTerminalText, parseAnsi, stripAnsi } from '../../chat/narration/ansi.js'
import type { TermSpan } from '../../chat/narration/ansi.js'
import { stripEnvelope, splitReadRange } from '../../chat/narration/envelope.js'
import { diffLines, diffRows, diffSummary } from '../../chat/narration/diff.js'
import type { DiffRow } from '../../chat/narration/diff.js'
import { FRESH_STATE, lexLine, lexLines } from '../../chat/narration/highlight.js'
import type { CodeSpan, LexState } from '../../chat/narration/highlight.js'
import { languageOfPath } from '../../chat/narration/language.js'
import type { CodeLanguage } from '../../chat/narration/language.js'
import { renderGlyph } from './icons.js'
import { createElapsedSpan } from './elapsed.js'
import { followTail } from './follow.js'
import { TOOL_NARRATION, clip, formatElapsed, narrateCall, splitPath } from '../../chat/narration/live.js'
import type { LiveCall } from '../../chat/narration/live.js'
import type { ReactApi } from './assistant.js'

type Block = Record<string, unknown>

export interface EditView {
  readonly path: string
  readonly before: string
  readonly after: string
}

export interface OutputPreview {
  readonly shown: string
  readonly hidden: number
}

const PREVIEW_LINES = 12
const RUNNING_PREVIEW_CHARS = 8_000
const RUNNING_PATCH_LINES = 60

interface RenderOptions {
  readonly expanded: boolean
  readonly mounted: boolean
  readonly onToggle: () => void
}

function followRef(options: RenderOptions | undefined): Record<string, unknown> {
  if (options === undefined) return {}
  return {
    ref: (element: HTMLElement | null) => {
      if (element === null || followed.has(element)) return
      const content = element.lastElementChild
      if (!(content instanceof HTMLElement)) return
      followed.add(element)
      followTail(element, content)
    },
  }
}

const followed = new WeakSet<HTMLElement>()

function asBlock(value: unknown): Block | undefined {
  return value !== null && typeof value === 'object' ? (value as Block) : undefined
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function maybeText(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

function list(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? value : []
}

export function toolRoot(node: unknown): Block | undefined {
  const data = asBlock(asBlock(node)?.data)
  return asBlock(data?.root)
}

export function toolName(block: unknown): string {
  return text(asBlock(block)?.name)
}

export function toolPhase(block: unknown): 'preparing' | 'start' | 'result' {
  const entry = asBlock(block)
  if (entry === undefined || entry.kind !== undefined) return 'result'
  return entry.phase === 'preparing' ? 'preparing' : 'start'
}

function argsReader(source: unknown): LiveCall['args'] {
  const args = asBlock(source)
  const read = args?.text
  if (typeof read !== 'function') return { text: () => undefined }
  return {
    text: (key: string) => {
      try {
        const value = (read as (this: unknown, name: string) => unknown).call(args, key)
        return typeof value === 'string' ? value : undefined
      } catch {
        return undefined
      }
    },
  }
}

function rawArgs(block: Block): string {
  const call = asBlock(block.call)
  const fromCall = text(call?.argsRaw)
  return fromCall.length > 0 ? fromCall : text(block.argsRaw)
}

export function parsedArgs(block: unknown): Record<string, unknown> | undefined {
  const entry = asBlock(block)
  if (entry === undefined) return undefined
  const raw = rawArgs(entry)
  if (raw.length > 0) {
    try {
      return asBlock(JSON.parse(raw))
    } catch {
      return undefined
    }
  }
  const args = entry.args
  const keys = asBlock(args)?.keys
  const names = typeof keys === 'function' ? (keys as (this: unknown) => unknown).call(args) : []
  const reader = argsReader(args)
  const out: Record<string, unknown> = {}
  let found = false
  for (const key of list(names)) {
    if (typeof key !== 'string') continue
    const value = reader.text(key)
    if (value === undefined) continue
    out[key] = value
    found = true
  }
  return found ? out : undefined
}

export function liveCallOf(block: unknown): LiveCall | undefined {
  const entry = asBlock(block)
  if (entry === undefined) return undefined
  const callId = text(entry.callId)
  const name = text(entry.name)
  if (callId.length === 0 || name.length === 0) return undefined
  return {
    callId,
    name,
    phase: toolPhase(entry) === 'preparing' ? 'preparing' : 'start',
    time: typeof entry.time === 'number' ? entry.time : 0,
    args: argsReader(entry.args),
  }
}

export function fileDiffOf(name: string, args: Record<string, unknown> | undefined): EditView | undefined {
  if (args === undefined) return undefined
  const path = maybeText(args.file_path) ?? maybeText(args.path) ?? ''
  if (name === 'edit') {
    const before = maybeText(args.old_string)
    const after = maybeText(args.new_string)
    if (before === undefined || after === undefined) return undefined
    return { path, before, after }
  }
  if (name === 'write') {
    const after = maybeText(args.content)
    if (after === undefined) return undefined
    return { path, before: '', after }
  }
  return undefined
}

export function patchTextOf(name: string, args: Record<string, unknown> | undefined): string | undefined {
  if (name !== 'apply_patch' || args === undefined) return undefined
  return maybeText(args.patch) ?? maybeText(args.input) ?? maybeText(args.diff)
}

export function commandOf(name: string, args: Record<string, unknown> | undefined): string | undefined {
  if ((name !== 'bash' && name !== 'pwsh') || args === undefined) return undefined
  return maybeText(args.command)
}

export function toolArgsText(block: unknown, shownInHeader: ReadonlySet<string> = HEADER_KEYS): string {
  const entry = asBlock(block)
  if (entry === undefined) return ''
  return argsSummary(parsedArgs(entry), shownInHeader)
}

export function toolOutputText(block: unknown): { output: string; isError: boolean } {
  const entry = asBlock(block)
  if (entry === undefined) return { output: '', isError: false }
  let output = ''
  for (const part of list(entry.content)) {
    const item = asBlock(part)
    if (item === undefined || item.type !== 'text') continue
    output += text(item.text)
  }
  const isError = entry.isError === true
  const error = asBlock(entry.error)
  const reason = text(error?.reason).length > 0 ? text(error?.reason) : text(error?.code)
  if (isError && reason.length > 0 && !output.includes(reason)) {
    output = output.length > 0 ? output + '\n' + reason : reason
  }
  return { output: output.trimEnd(), isError }
}

export function tailPreview(source: string, limit = PREVIEW_LINES): OutputPreview {
  if (source.length === 0) return { shown: '', hidden: 0 }
  const lines = source.split('\n')
  if (lines.length <= limit) return { shown: source, hidden: 0 }
  return { shown: lines.slice(lines.length - limit).join('\n'), hidden: lines.length - limit }
}

function sliceSpans(spans: readonly TermSpan[], from: number, to = Number.POSITIVE_INFINITY): TermSpan[] {
  const out: TermSpan[] = []
  let cursor = 0
  for (const span of spans) {
    const start = cursor
    cursor += span.text.length
    const head = Math.max(start, from)
    const end = Math.min(cursor, to)
    if (head >= end) continue
    const offset = head - start
    const cut = end - head
    out.push(offset === 0 && cut === span.text.length ? span : { ...span, text: span.text.slice(offset, offset + cut) })
  }
  return out
}

const HEADER_KEYS = new Set([
  'command', 'content', 'description', 'diff', 'file_path', 'input', 'name',
  'new_string', 'old_string', 'patch', 'path', 'pattern', 'prompt', 'query', 'url',
])

const NO_HEADER_KEYS: ReadonlySet<string> = new Set()

function describeValue(value: unknown): string {
  if (typeof value === 'string') return clip(value, 48)
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  if (Array.isArray(value)) return String(value.length) + (value.length === 1 ? ' item' : ' items')
  if (value === null || value === undefined) return ''
  if (typeof value === 'object') {
    const count = Object.keys(value).length
    return String(count) + (count === 1 ? ' field' : ' fields')
  }
  return clip(String(value), 48)
}

export function argsSummary(
  args: Record<string, unknown> | undefined,
  shownInHeader: ReadonlySet<string> = HEADER_KEYS,
  limit = 6,
): string {
  if (args === undefined) return ''
  const parts: string[] = []
  for (const [key, value] of Object.entries(args)) {
    if (shownInHeader.has(key)) continue
    const described = describeValue(value)
    if (described.length === 0) continue
    parts.push(key + ' ' + described)
    if (parts.length >= limit) break
  }
  return parts.join(' \u00b7 ')
}

export function toolDuration(block: unknown, now: number): number {
  const entry = asBlock(block)
  if (entry === undefined) return 0
  const finished = typeof entry.time === 'number' ? entry.time : 0
  const started = typeof entry.callTime === 'number' ? entry.callTime : 0
  if (toolPhase(entry) === 'result') return started > 0 && finished > started ? finished - started : 0
  return started > 0 ? Math.max(0, now - started) : 0
}

const STATE_LABEL: Readonly<Record<string, string>> = {
  preparing: 'preparing',
  start: 'running',
  result: 'done',
}

export interface PatchLine {
  readonly text: string
  readonly kind: string
}

export interface CardData {
  readonly callId: string
  readonly name: string
  readonly phase: 'preparing' | 'start' | 'result'
  readonly stateKey: string
  readonly state: string
  readonly isError: boolean
  readonly verb: string
  readonly argument: string
  readonly added: number
  readonly removed: number
  readonly rows: readonly DiffRow[] | undefined
  readonly rowTokens: readonly (readonly CodeSpan[])[]
  readonly patchLines: readonly PatchLine[] | undefined
  readonly patchTokens: readonly (readonly CodeSpan[])[]
  readonly command: string | undefined
  readonly commandSpans: readonly TermSpan[]
  readonly meta: string
  readonly argsText: string
  readonly outputSpans: readonly TermSpan[]
  readonly foldSpans: readonly TermSpan[]
  readonly previewHidden: number
  readonly showOutput: boolean
  readonly settledDuration: number
  readonly startedAt: number
  readonly subCalls: readonly unknown[]
}

const cardCache = new WeakMap<object, CardData>()

export function cardDataOf(block: unknown): CardData | undefined {
  const entry = asBlock(block)
  if (entry === undefined) return undefined
  const cached = cardCache.get(entry)
  if (cached !== undefined) return cached
  const data = deriveCard(entry)
  if (data.phase === 'result') cardCache.set(entry, data)
  return data
}

function outputTail(entry: Block, limit: number): string {
  const parts = list(entry.content)
  const kept: string[] = []
  let length = 0
  for (let index = parts.length - 1; index >= 0 && length < limit; index -= 1) {
    const item = asBlock(parts[index])
    if (item === undefined || item.type !== 'text') continue
    const piece = text(item.text)
    const keepable = piece.length > limit ? piece.slice(piece.length - limit) : piece
    kept.unshift(keepable)
    length += keepable.length
  }
  const joined = kept.join('')
  return joined.length > limit ? joined.slice(joined.length - limit) : joined
}

function runningOutput(entry: Block): { output: string; isError: boolean } {
  return { output: outputTail(entry, RUNNING_PREVIEW_CHARS), isError: entry.isError === true }
}

function patchKind(line: string): 'add' | 'remove' | 'equal' {
  const marker = line.charAt(0)
  return marker === '+' ? 'add' : marker === '-' ? 'remove' : 'equal'
}

function previewPatch(patch: string, limit = RUNNING_PATCH_LINES): PatchLine[] {
  const tail = patch.length > RUNNING_PREVIEW_CHARS ? patch.slice(patch.length - RUNNING_PREVIEW_CHARS) : patch
  const lines = tail.split('\n')
  const kept = lines.length > limit ? lines.slice(lines.length - limit) : lines
  return kept.map((line) => ({ text: line, kind: patchKind(line) }))
}

function deriveCard(entry: Block): CardData {
  const name = toolName(entry)
  const phase = toolPhase(entry)
  const settled = phase === 'result'
  const { output, isError } = settled ? toolOutputText(entry) : runningOutput(entry)
  const stateKey = isError ? 'failed' : settled ? 'done' : phase
  const state = settled ? (isError ? 'failed' : 'done') : STATE_LABEL[phase] ?? ''
  const call = liveCallOf(entry)
  const narration = call === undefined ? undefined : narrateCall(call, 240)
  const args = parsedArgs(entry)
  const editView = settled ? fileDiffOf(name, args) : undefined
  const patch = patchTextOf(name, args)
  const hasFileView = editView !== undefined || patch !== undefined
  const command = commandOf(name, args)
  const cleaned = cleanOutput(output)
  const known = TOOL_NARRATION[name] !== undefined
  const extras = known ? argsSummary(args) : ''
  const meta = [extras, cleaned.range ?? ''].filter((part) => part.length > 0).join(' \u00b7 ')
  const argsText = known ? '' : toolArgsText(entry, NO_HEADER_KEYS)

  let rows: readonly DiffRow[] | undefined
  let rowTokens: readonly (readonly CodeSpan[])[] = []
  let added = 0
  let removed = 0
  if (editView !== undefined) {
    const lines = diffLines(editView.before, editView.after)
    const summary = diffSummary(lines)
    const language = languageOfArgs(args)
    const oldSpans = lexLines(editView.before.split('\n'), language)
    const newSpans = lexLines(editView.after.split('\n'), language)
    rows = diffRows(lines).rows
    rowTokens = lines.map((line) => {
      if (line.kind === 'add' && line.newLine !== null) return newSpans[line.newLine - 1] ?? []
      if (line.kind === 'remove' && line.oldLine !== null) return oldSpans[line.oldLine - 1] ?? []
      if (line.kind === 'equal' && line.newLine !== null) return newSpans[line.newLine - 1] ?? []
      return []
    })
    added = summary.added
    removed = summary.removed
  }

  let patchLines: readonly PatchLine[] | undefined
  let patchTokens: readonly (readonly CodeSpan[])[] = []
  if (patch !== undefined) {
    if (settled) {
      const tokenized = tokenizePatch(patch)
      patchLines = tokenized.lines
      patchTokens = tokenized.tokens
    } else {
      patchLines = previewPatch(patch)
    }
  }

  const preview = settled ? tailPreview(cleaned.body, PREVIEW_LINES) : { shown: cleaned.body, hidden: 0 }
  const folded = preview.hidden > 0
  const foldText = folded ? cleaned.body.slice(0, cleaned.body.length - preview.shown.length - 1) : ''
  const foldLength = stripAnsi(foldText).length
  const bodySpans = parseAnsi(cleaned.body)
  const startedAt = typeof entry.callTime === 'number' ? entry.callTime : typeof entry.time === 'number' ? entry.time : 0

  return {
    callId: text(entry.callId),
    name,
    phase,
    stateKey,
    state,
    isError,
    verb: narration?.verb ?? (name || 'Tool'),
    argument: command === undefined ? narration?.argument ?? '' : '',
    added,
    removed,
    rows,
    rowTokens,
    patchLines,
    patchTokens,
    command,
    commandSpans: command === undefined ? [] : parseAnsi(command),
    meta,
    argsText,
    outputSpans: sliceSpans(bodySpans, folded ? foldLength + 1 : 0),
    foldSpans: sliceSpans(bodySpans, 0, foldLength),
    previewHidden: preview.hidden,
    showOutput: cleaned.body.length > 0 && (!hasFileView || isError),
    settledDuration: toolDuration(entry, 0),
    startedAt,
    subCalls: list(entry.subCalls),
  }
}

function renderSpans(React: ReactApi, spans: readonly TermSpan[]): unknown {
  const h = React.createElement
  return spans.map((span, index) =>
    h(
      'span',
      {
        key: String(index),
        className: 'd0nj-term',
        'data-tone': span.tone,
        'data-bold': span.bold ? 'true' : undefined,
        'data-dim': span.dim ? 'true' : undefined,
        'data-underline': span.underline ? 'true' : undefined,
      },
      span.text,
    ),
  )
}

function renderCode(React: ReactApi, spans: readonly CodeSpan[], fallback: string): unknown {
  const h = React.createElement
  if (spans.length === 0) return fallback
  return spans.map((span, index) =>
    span.tone === 'plain'
      ? span.text
      : h('span', { key: String(index), className: 'd0nj-code', 'data-tone': span.tone }, span.text),
  )
}

function renderDiffRows(React: ReactApi, data: CardData, options: RenderOptions | undefined): unknown {
  const h = React.createElement
  return h(
    'div',
    {
      className: 'd0nj-diff',
      'data-added': String(data.added),
      'data-removed': String(data.removed),
      ...followRef(options),
    },
    h(
      'pre',
      { className: 'd0nj-diff-body' },
      (data.rows ?? []).map((row, index) =>
        h(
          'span',
          { key: String(index), className: 'd0nj-diff-line', 'data-kind': row.kind },
          row.kind === 'hunk'
            ? row.text
            : [
                h('span', { key: 's', className: 'd0nj-diff-sign' }, row.sign),
                h('span', { key: 'n', className: 'd0nj-diff-no' }, row.number.padStart(row.digits)),
                h('span', { key: 'b', className: 'd0nj-diff-bar' }, '\u2502'),
                h('span', { key: 't', className: 'd0nj-diff-text' }, renderCode(React, data.rowTokens[index] ?? [], row.text)),
              ],
        ),
      ),
    ),
  )
}

function renderPatchLines(React: ReactApi, data: CardData, options: RenderOptions | undefined): unknown {
  const h = React.createElement
  return h(
    'div',
    { className: 'd0nj-diff', ...followRef(options) },
    h(
      'pre',
      { className: 'd0nj-diff-body' },
      (data.patchLines ?? []).map((line, index) =>
        h(
          'span',
          { key: String(index), className: 'd0nj-diff-line', 'data-kind': line.kind },
          line.kind === 'equal'
            ? line.text
            : [
                h('span', { key: 's', className: 'd0nj-diff-sign' }, line.text.slice(0, 1)),
                h('span', { key: 't', className: 'd0nj-diff-text' }, renderCode(React, data.patchTokens[index] ?? [], line.text.slice(1))),
              ],
        ),
      ),
    ),
  )
}

interface Disclosure {
  readonly toggle: unknown
  readonly fold: unknown
}

function renderDisclosure(React: ReactApi, data: CardData, options: RenderOptions | undefined): Disclosure {
  if (options === undefined || data.phase !== 'result' || data.previewHidden === 0) {
    return { toggle: null, fold: null }
  }
  const h = React.createElement
  const id = data.callId.length === 0 ? undefined : 'd0nj-tool-fold-' + data.callId
  return {
    toggle: h(
      'button',
      {
        type: 'button',
        className: 'd0nj-tool-more',
        'aria-expanded': options.expanded,
        'aria-controls': id,
        onClick: options.onToggle,
      },
      options.expanded ? 'collapse' : '\u2026 ' + String(data.previewHidden) + ' earlier lines',
    ),
    fold: h(
      'div',
      { className: 'd0nj-tool-fold', id, 'data-expanded': String(options.expanded) },
      options.mounted
        ? h('pre', { className: 'd0nj-tool-fold-body' }, renderSpans(React, data.foldSpans))
        : null,
    ),
  }
}

function renderOutput(React: ReactApi, data: CardData, options: RenderOptions | undefined): unknown {
  const h = React.createElement
  const disclosure = renderDisclosure(React, data, options)
  return h(
    'div',
    { className: 'd0nj-tool-out-wrap' },
    disclosure.toggle,
    h(
      'div',
      { className: 'd0nj-tool-output', ...followRef(options) },
      disclosure.fold,
      h('pre', { className: 'd0nj-tool-output-body' }, renderSpans(React, data.outputSpans)),
    ),
  )
}

function languageOfArgs(args: Record<string, unknown> | undefined): CodeLanguage {
  if (args === undefined) return 'unknown'
  for (const key of ['file_path', 'path', 'filePath', 'target']) {
    const value = args[key]
    if (typeof value === 'string' && value.length > 0) return languageOfPath(value)
  }
  return 'unknown'
}

function languageOfPatch(patch: string): CodeLanguage {
  const header = /^(?:\+\+\+ [ab]\/|\\*\\*\\* (?:Update|Add|Delete) File: ?)(.+)$/mu.exec(patch)
  const path = header?.[1]
  return path === undefined ? 'unknown' : languageOfPath(path.trim())
}

function tokenizePatch(patch: string): { lines: PatchLine[]; tokens: CodeSpan[][] } {
  const language = languageOfPatch(patch)
  const carried: Record<'add' | 'remove' | 'equal', LexState> = {
    add: FRESH_STATE,
    remove: FRESH_STATE,
    equal: FRESH_STATE,
  }
  const lines: PatchLine[] = []
  const tokens: CodeSpan[][] = []
  for (const text of patch.split('\n')) {
    const marker = text.charAt(0)
    const kind = patchKind(text)
    lines.push({ text, kind })
    if (marker === '@' || marker === '*' || text.startsWith('+++') || text.startsWith('---')) {
      tokens.push([])
      continue
    }
    const body = kind === 'equal' ? text : text.slice(1)
    const result = lexLine(body, carried[kind], language)
    carried[kind] = result.state
    tokens.push([...result.spans])
  }
  return { lines, tokens }
}

export function summarizeOutput(body: string): string {
  const trimmed = body.trim()
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return body
  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed)
  } catch {
    return body
  }
  if (Array.isArray(parsed)) {
    return String(parsed.length) + (parsed.length === 1 ? ' item' : ' items')
  }
  if (parsed === null || typeof parsed !== 'object') return body
  const parts: string[] = []
  for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
    const described = describeValue(value)
    if (described.length > 0) parts.push(key + ' ' + described)
    if (parts.length >= 4) break
  }
  return parts.join(' \u00b7 ')
}

export function cleanOutput(output: string): { body: string; range: string | null } {
  const cleaned = summarizeOutput(compactOutput(normalizeTerminalText(stripEnvelope(output))))
  const split = splitReadRange(cleaned)
  return { body: split.text, range: split.range }
}

function renderBlock(
  React: ReactApi,
  ElapsedSpan: (props: { readonly startedAt: number }) => unknown,
  block: unknown,
  depth: number,
  options: RenderOptions | undefined,
): unknown {
  const h = React.createElement
  const data = cardDataOf(block)
  if (data === undefined || depth > 4) return null

  const parts = splitPath(data.argument)
  const time =
    data.phase === 'result'
      ? data.settledDuration > 0
        ? formatElapsed(data.settledDuration)
        : null
      : data.startedAt > 0
        ? h(ElapsedSpan, { startedAt: data.startedAt })
        : null

  const stat = data.rows === undefined ? '' : '+' + String(data.added) + ' \u2212' + String(data.removed)

  const body =
    data.rows !== undefined
      ? renderDiffRows(React, data, options)
      : data.patchLines !== undefined
        ? renderPatchLines(React, data, options)
        : data.command !== undefined
          ? h(
              'pre',
              { className: 'd0nj-tool-command' },
              h('span', { className: 'd0nj-tool-prompt' }, '\u276f '),
              renderSpans(React, data.commandSpans),
            )
          : data.meta.length > 0
            ? h('div', { className: 'd0nj-tool-meta' }, data.meta)
            : data.argsText.length > 0
              ? h('pre', { className: 'd0nj-tool-args' }, data.argsText)
              : null

  return h(
    'div',
    { className: 'd0nj-tool', 'data-error': String(data.isError), 'data-state': data.stateKey },
    h(
      'div',
      { className: 'd0nj-tool-head' },
      renderToolIcon(React, data.stateKey),
      h('span', { className: 'd0nj-tool-verb' }, data.verb),
      h(
        'span',
        { className: 'd0nj-tool-target' },
        parts.directory.length > 0 ? h('span', { className: 'd0nj-narr-dir' }, parts.directory) : null,
        h('span', { className: 'd0nj-narr-base' }, parts.base),
      ),
      stat.length > 0 ? h('span', { className: 'd0nj-tool-stat' }, stat) : null,
      h('span', { className: 'd0nj-tool-state' }, time === null ? data.state : [time, ' \u00b7 ', data.state]),
    ),
    body,
    data.showOutput ? renderOutput(React, data, options) : null,
    data.subCalls.length > 0
      ? h(
          'div',
          { className: 'd0nj-tool-sub' },
          data.subCalls.map((sub) => renderBlock(React, ElapsedSpan, sub, depth + 1, undefined) ?? null),
        )
      : null,
  )
}

export function toolIconShape(stateKey: string): 'spin' | 'beat' | 'check' | 'cross' {
  if (stateKey === 'start') return 'spin'
  if (stateKey === 'preparing') return 'beat'
  return stateKey === 'failed' ? 'cross' : 'check'
}

function renderToolIcon(React: ReactApi, stateKey: string): unknown {
  return renderGlyph(React, toolIconShape(stateKey), {
    className: 'd0nj-tool-icon',
    'data-state': stateKey,
  })
}

interface FoldState {
  readonly open: boolean
  readonly seen: boolean
}

const CLOSED_FOLD: FoldState = { open: false, seen: false }

export function createToolNarration(React: ReactApi): (props: { readonly node?: unknown }) => unknown {
  const ElapsedSpan = createElapsedSpan(React)

  return function ToolNarration(props: { readonly node?: unknown }): unknown {
    const [fold, setFold] = React.useState<FoldState>(CLOSED_FOLD)
    return renderBlock(React, ElapsedSpan, toolRoot(props.node), 0, {
      expanded: fold.open,
      mounted: fold.open || fold.seen,
      onToggle: () => setFold((previous) => ({ open: !previous.open, seen: true })),
    })
  }
}
