export interface DiffHunk {
  readonly path: string
  readonly before: string | null
  readonly after: string
  readonly operation?: 'create' | 'update'
}

export type DiffRowKind = 'context' | 'delete' | 'add'

export interface DiffRow {
  readonly kind: DiffRowKind
  readonly text: string
  readonly oldLine: number | undefined
  readonly newLine: number | undefined
}

export interface DiffTotals {
  readonly added: number
  readonly removed: number
}

export const NO_HUNKS: readonly DiffHunk[] = []

function linesOf(text: string | null): string[] {
  if (text === null || text === '') return text === null ? [] : ['']
  const normalized = text.replaceAll('\r\n', '\n')
  const trimmed = normalized.endsWith('\n') ? normalized.slice(0, -1) : normalized
  return trimmed.split('\n')
}

function commonPrefixLength(left: readonly string[], right: readonly string[]): number {
  const limit = Math.min(left.length, right.length)
  let count = 0
  while (count < limit && left[count] === right[count]) count += 1
  return count
}

function commonSuffixLength(left: readonly string[], right: readonly string[], prefix: number): number {
  const limit = Math.min(left.length, right.length) - prefix
  let count = 0
  while (count < limit && left[left.length - 1 - count] === right[right.length - 1 - count]) count += 1
  return count
}

export function hunkRows(hunk: DiffHunk): DiffRow[] {
  const before = linesOf(hunk.before)
  const after = linesOf(hunk.after)
  const prefix = commonPrefixLength(before, after)
  const suffix = commonSuffixLength(before, after, prefix)
  const rows: DiffRow[] = []
  let oldLine = 1
  let newLine = 1

  for (let index = 0; index < prefix; index += 1) {
    rows.push({ kind: 'context', text: before[index] ?? '', oldLine, newLine })
    oldLine += 1
    newLine += 1
  }

  for (let index = prefix; index < before.length - suffix; index += 1) {
    rows.push({ kind: 'delete', text: before[index] ?? '', oldLine, newLine: undefined })
    oldLine += 1
  }

  for (let index = prefix; index < after.length - suffix; index += 1) {
    rows.push({ kind: 'add', text: after[index] ?? '', oldLine: undefined, newLine })
    newLine += 1
  }

  for (let index = before.length - suffix; index < before.length; index += 1) {
    rows.push({ kind: 'context', text: before[index] ?? '', oldLine, newLine })
    oldLine += 1
    newLine += 1
  }

  return rows
}

export function diffTotals(rows: readonly DiffRow[]): DiffTotals {
  let added = 0
  let removed = 0
  for (const row of rows) {
    if (row.kind === 'add') added += 1
    if (row.kind === 'delete') removed += 1
  }
  return { added, removed }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

export function metaHunks(meta: unknown): DiffHunk[] {
  if (!isRecord(meta)) return []
  const diffs = meta.diffs
  if (!Array.isArray(diffs)) return []
  const hunks: DiffHunk[] = []
  for (const entry of diffs) {
    if (!isRecord(entry)) continue
    const path = entry.path
    const after = entry.after
    if (typeof path !== 'string' || path === '' || typeof after !== 'string') continue
    const before = typeof entry.before === 'string' ? entry.before : entry.before === null ? null : undefined
    if (before === undefined) continue
    const operation = entry.operation === 'create' || entry.operation === 'update' ? entry.operation : undefined
    hunks.push({ path, before, after, ...(operation === undefined ? {} : { operation }) })
  }
  return hunks
}

function stringField(source: Record<string, unknown>, key: string): string | undefined {
  const value = source[key]
  return typeof value === 'string' ? value : undefined
}

export function runningHunks(toolName: string, args: unknown): DiffHunk[] {
  if (!isRecord(args)) return []
  const path = stringField(args, 'file_path')
  if (path === undefined) return []
  if (toolName === 'write') {
    const content = stringField(args, 'content')
    if (content === undefined) return []
    return [{ path, before: null, after: content, operation: 'create' }]
  }
  if (toolName === 'edit') {
    const oldText = stringField(args, 'old_string')
    const newText = stringField(args, 'new_string')
    if (oldText === undefined || newText === undefined) return []
    return [{ path, before: oldText, after: newText }]
  }
  return []
}

export function shortenPath(path: string, cwd: string | undefined, home: string | undefined): string {
  for (const root of [cwd, home]) {
    if (root === undefined || root === '') continue
    const normalizedRoot = root.replaceAll('\\', '/').replace(/\/$/u, '')
    const normalizedPath = path.replaceAll('\\', '/')
    if (normalizedPath === normalizedRoot) return normalizedPath.split('/').pop() ?? normalizedPath
    if (normalizedPath.startsWith(normalizedRoot + '/')) {
      return normalizedPath.slice(normalizedRoot.length + 1)
    }
  }
  return path
}
