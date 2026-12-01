import { NO_HUNKS, diffTotals, hunkRows, metaHunks, runningHunks, shortenPath } from '../diff-model.js'
import { languageForPath, tokenize } from '../highlight.js'
import { CARD_CLASS, CARD_RADIUS } from './chat/style.js'
import type { DiffHunk, DiffRow } from '../diff-model.js'
import type { Token, TokenKind } from '../highlight.js'

export const TOOL_VIEW_KEYS = ['write', 'edit', 'apply_patch'] as const

export type ToolViewKey = (typeof TOOL_VIEW_KEYS)[number]

export interface ToolViewRuntime {
  createElement: (type: unknown, props?: unknown, ...children: unknown[]) => unknown
  useState: <T>(initial: T) => [T, (next: T) => void]
}

export interface ToolViewProps {
  readonly phase?: string
  readonly toolName?: string
  readonly cwd?: string | undefined
  readonly home?: string | undefined
  readonly block?: unknown
  readonly openFile?: (path: string, options?: { line?: number }) => void
}

interface BlockShape {
  readonly args?: unknown
  readonly meta?: unknown
  readonly isError?: unknown
}

const TOKEN_COLOURS: Record<TokenKind, string | undefined> = {
  plain: undefined,
  comment: 'var(--shiki-token-comment)',
  string: 'var(--shiki-token-string)',
  number: 'var(--shiki-token-constant)',
  keyword: 'var(--shiki-token-keyword)',
  literal: 'var(--shiki-token-constant)',
  function: 'var(--shiki-token-function)',
  property: 'var(--shiki-token-parameter)',
  type: 'var(--shiki-token-function)',
  tag: 'var(--shiki-token-keyword)',
  attribute: 'var(--shiki-token-parameter)',
  variable: 'var(--shiki-token-constant)',
  operator: 'var(--shiki-token-punctuation)',
  punctuation: 'var(--shiki-token-punctuation)',
  heading: 'var(--shiki-token-keyword)',
}

const ACTION_LABELS: Record<string, string> = {
  write: 'Writing',
  edit: 'Editing',
  apply_patch: 'Patching',
}

const MAX_ROWS = 400

interface DiffView {
  readonly hunks: readonly DiffHunk[]
  readonly rows: readonly (readonly DiffRow[])[]
  readonly tokens: readonly (readonly (readonly Token[])[])[]
  readonly added: number
  readonly removed: number
  readonly width: number
}

const metaCache = new WeakMap<object, readonly DiffHunk[]>()
const runningCache = new WeakMap<object, Map<string, readonly DiffHunk[]>>()
const viewCache = new WeakMap<readonly DiffHunk[], DiffView>()

function asBlock(block: unknown): BlockShape {
  return typeof block === 'object' && block !== null ? (block as BlockShape) : {}
}

function settledHunks(meta: unknown): readonly DiffHunk[] {
  if (typeof meta !== 'object' || meta === null) return NO_HUNKS
  const cached = metaCache.get(meta)
  if (cached !== undefined) return cached
  const hunks = metaHunks(meta)
  metaCache.set(meta, hunks)
  return hunks
}

function argumentHunks(toolName: string, args: unknown): readonly DiffHunk[] {
  if (typeof args !== 'object' || args === null) return NO_HUNKS
  const bucket = runningCache.get(args)
  const cached = bucket?.get(toolName)
  if (cached !== undefined) return cached
  const hunks = runningHunks(toolName, args)
  const next = bucket ?? new Map<string, readonly DiffHunk[]>()
  next.set(toolName, hunks)
  runningCache.set(args, next)
  return hunks
}

function hunksOf(phase: string, toolName: string, block: BlockShape): readonly DiffHunk[] {
  if (phase === 'result') {
    const settled = settledHunks(block.meta)
    if (settled.length > 0) return settled
  }
  return argumentHunks(toolName, block.args)
}

function totalsOf(rows: readonly (readonly DiffRow[])[]): { added: number; removed: number; width: number } {
  let added = 0
  let removed = 0
  let widest = 0
  for (const hunkRows of rows) {
    const totals = diffTotals(hunkRows)
    added += totals.added
    removed += totals.removed
    widest = Math.max(widest, hunkRows.length + 1)
  }
  return { added, removed, width: String(widest).length }
}

function deriveView(hunks: readonly DiffHunk[]): DiffView {
  const rows = hunks.map((hunk) => hunkRows(hunk))
  const tokens = hunks.map((hunk, index) => rowTokenLines(hunk, (rows[index] ?? []).slice(0, MAX_ROWS)))
  return { hunks, rows, tokens, ...totalsOf(rows) }
}

function viewOf(phase: string, toolName: string, block: BlockShape): DiffView {
  const hunks = hunksOf(phase, toolName, block)
  const cached = viewCache.get(hunks)
  if (cached !== undefined) return cached
  const view = deriveView(hunks)
  viewCache.set(hunks, view)
  return view
}

function rowTokenLines(hunk: DiffHunk, rows: readonly DiffRow[]): Token[][] {
  const language = languageForPath(hunk.path)
  return tokenize(language, rows.map((row) => row.text).join('\n'))
}

function statusOf(phase: string, block: BlockShape): { label: string; tone: 'running' | 'ok' | 'error' } {
  if (block.isError === true) return { label: 'failed', tone: 'error' }
  if (phase === 'result') return { label: 'done', tone: 'ok' }
  if (phase === 'start') return { label: 'running', tone: 'running' }
  return { label: 'preparing', tone: 'running' }
}

function styles(): Record<string, Record<string, unknown>> {
  const mono = {
    fontFamily: 'var(--ds-font-family-code)',
    fontSize: 'var(--dsh-code-font-size, 12px)',
    lineHeight: 'var(--dsw-font-markdown-code-line-height, 1.7)',
  }
  return {
    card: {
      border: '1px solid var(--dsw-alias-border-l1)',
      borderRadius: CARD_RADIUS,
      background: 'var(--dsw-alias-bg-layer-1)',
      overflow: 'hidden',
      margin: '6px 0',
    },
    header: {
      display: 'flex',
      alignItems: 'center',
      gap: '8px',
      padding: '8px 10px',
      cursor: 'pointer',
      fontFamily: 'var(--ds-font-family-code)',
      fontSize: 'var(--dsh-code-font-size, 12px)',
      color: 'var(--dsw-alias-label-secondary)',
    },
    chevron: { width: '10px', flex: '0 0 auto', opacity: 0.75 },
    action: { color: 'var(--dsw-alias-label-primary)', flex: '0 0 auto' },
    path: {
      flex: '1 1 auto',
      minWidth: 0,
      overflow: 'hidden',
      textOverflow: 'ellipsis',
      whiteSpace: 'nowrap',
      textDecoration: 'underline dotted',
    },
    counts: { display: 'flex', gap: '6px', flex: '0 0 auto' },
    added: { color: 'var(--dsw-alias-state-success-primary)' },
    removed: { color: 'var(--dsw-alias-state-error-primary)' },
    status: { flex: '0 0 auto', opacity: 0.8 },
    statusError: { flex: '0 0 auto', color: 'var(--dsw-alias-state-error-primary)' },
    body: {
      borderTop: '1px solid var(--dsw-alias-border-l1)',
      padding: '6px 0',
      overflowX: 'auto',
      background: 'var(--shiki-background)',
      color: 'var(--shiki-foreground)',
      ...mono,
    },
    file: {
      padding: '2px 10px 6px',
      color: 'var(--dsw-alias-label-secondary)',
      ...mono,
    },
    row: { display: 'flex', alignItems: 'flex-start', whiteSpace: 'pre' },
    rowAdd: { background: 'color-mix(in srgb, var(--dsw-alias-state-success-primary) 14%, transparent)' },
    rowDelete: { background: 'color-mix(in srgb, var(--dsw-alias-state-error-primary) 14%, transparent)' },
    gutter: {
      flex: '0 0 auto',
      minWidth: '34px',
      padding: '0 6px',
      textAlign: 'right',
      color: 'var(--dsw-alias-label-secondary)',
      opacity: 0.7,
      userSelect: 'none',
    },
    mark: { flex: '0 0 auto', width: '14px', textAlign: 'center', userSelect: 'none', opacity: 0.8 },
    code: { flex: '1 1 auto', paddingRight: '12px' },
    more: { padding: '4px 12px', opacity: 0.7 },
  }
}

function tokenStyle(kind: TokenKind): Record<string, string> | undefined {
  const colour = TOKEN_COLOURS[kind]
  return colour === undefined ? undefined : { color: colour }
}

function renderTokens(h: ToolViewRuntime['createElement'], tokens: readonly Token[]): unknown[] {
  return tokens.map((token, index) => {
    const colour = tokenStyle(token.kind)
    return h('span', colour === undefined ? { key: index } : { key: index, style: colour }, token.text)
  })
}

export function ToolDiffView(React: ToolViewRuntime, props: ToolViewProps): unknown {
  const h = React.createElement
  const s = styles()
  const [expanded, setExpanded] = React.useState(true)
  const phase = props.phase ?? 'preparing'
  const toolName = props.toolName ?? 'write'
  const block = asBlock(props.block)
  const view = viewOf(phase, toolName, block)
  const status = statusOf(phase, block)
  const primaryPath = view.hunks[0]?.path
  const displayPath = primaryPath === undefined ? '' : shortenPath(primaryPath, props.cwd, props.home)
  const toggle = (): void => {
    setExpanded(!expanded)
  }
  const openFile = props.openFile
  const openFromHeader = primaryPath === undefined || openFile === undefined
    ? undefined
    : (event: { stopPropagation: () => void }): void => {
        event.stopPropagation()
        openFile(primaryPath)
      }

  const header = h(
    'div',
    { style: s.header, role: 'button', 'aria-expanded': expanded, onClick: toggle },
    h('span', { style: s.chevron }, expanded ? '\u25be' : '\u25b8'),
    h('span', { style: s.action }, ACTION_LABELS[toolName] ?? 'Writing'),
    h('span', { style: openFromHeader === undefined ? s.path : { ...s.path, cursor: 'pointer' }, title: primaryPath ?? '', onClick: openFromHeader }, displayPath),
    h(
      'span',
      { style: s.counts },
      h('span', { style: s.added }, `+${String(view.added)}`),
      h('span', { style: s.removed }, `\u2212${String(view.removed)}`),
    ),
    h('span', { style: status.tone === 'error' ? s.statusError : s.status }, status.label),
  )

  if (!expanded) return h('div', { style: s.card, className: CARD_CLASS }, header)
  if (view.hunks.length === 0) return h('div', { style: s.card, className: CARD_CLASS }, header)

  const width = view.width
  const sections: unknown[] = []
  view.hunks.forEach((hunk, hunkIndex) => {
    const rows = view.rows[hunkIndex] ?? []
    const tokens = view.tokens[hunkIndex] ?? []
    const body: unknown[] = []
    if (view.hunks.length > 1) body.push(h('div', { key: 'file', style: s.file }, shortenPath(hunk.path, props.cwd, props.home)))
    const visible = rows.slice(0, MAX_ROWS)
    visible.forEach((row, index) => {
      const rowStyle = { ...s.row, ...(row.kind === 'add' ? s.rowAdd : row.kind === 'delete' ? s.rowDelete : {}) }
      const mark = row.kind === 'add' ? '+' : row.kind === 'delete' ? '-' : ' '
      body.push(
        h(
          'div',
          { key: `row-${String(index)}`, style: rowStyle },
          h(
            'span',
            { style: s.gutter, 'aria-hidden': 'true' },
            row.oldLine === undefined ? ' '.repeat(width) : String(row.oldLine).padStart(width, ' '),
          ),
          h('span', { style: s.gutter, 'aria-hidden': 'true' }, row.newLine === undefined ? ' '.repeat(width) : String(row.newLine).padStart(width, ' ')),
          h('span', { style: s.mark, 'aria-hidden': 'true' }, mark),
          h('span', { style: s.code }, ...renderTokens(h, tokens[index] ?? [])),
        ),
      )
    })
    if (rows.length > MAX_ROWS) {
      body.push(h('div', { key: 'more', style: s.more }, `\u2026 ${String(rows.length - MAX_ROWS)} more lines`))
    }
    sections.push(h('div', { key: hunk.path, style: view.hunks.length > 1 ? {} : { display: 'contents' } }, ...body))
  })

  return h(
    'div',
    { style: s.card, className: CARD_CLASS, 'data-d0nj-diff': '' },
    header,
    h('div', { style: s.body }, ...sections),
  )
}

export function toolViewComponent(React: ToolViewRuntime): (props: ToolViewProps) => unknown {
  return (props: ToolViewProps): unknown => ToolDiffView(React, props)
}

export function registerToolViews(
  slots: {
    inject: (owner: string, register: () => () => void) => void
    register: (options: { name: string; key: string }, component: unknown) => () => void
  },
  component: (props: ToolViewProps) => unknown,
  effect: (mount: () => () => void) => void,
): void {
  for (const key of TOOL_VIEW_KEYS) {
    effect(() => {
      slots.inject('tool.call.toolview', () => slots.register({ name: 'tool.call.toolview', key }, component))
      return () => {}
    })
  }
}
