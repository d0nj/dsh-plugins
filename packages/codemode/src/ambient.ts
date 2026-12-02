export const AMBIENT_ACCESS_CODE = 'AMBIENT_ACCESS'

export const AMBIENT_CONSTRUCTS = ['import', 'require', 'process', 'eval', 'function', 'child_process', 'fetch'] as const

export type AmbientConstruct = (typeof AMBIENT_CONSTRUCTS)[number]

export interface AmbientViolation {
  readonly construct: AmbientConstruct
  readonly label: string
  readonly snippet: string
  readonly index: number
  readonly line: number
  readonly column: number
}

export interface AmbientGateOptions {
  readonly bound: readonly string[]
  readonly allow: boolean
}

const CONSTRUCT_LABELS = {
  import: 'dynamic import',
  require: 'require call',
  process: 'process global',
  eval: 'eval call',
  function: 'new Function',
  child_process: 'child_process',
  fetch: 'bare fetch call',
} as const satisfies Record<AmbientConstruct, string>

const WRITABLE_TOOLS = ['read', 'write', 'edit', 'grep', 'glob', 'pwsh'] as const

const VALUE_KEYWORDS = new Set(['await', 'case', 'delete', 'do', 'else', 'in', 'instanceof', 'new', 'of', 'return', 'throw', 'typeof', 'void', 'yield'])

const IDENTIFIER_START = /[A-Za-z_$]/
const IDENTIFIER_PART = /[A-Za-z0-9_$]/
const DIGIT = /[0-9]/
const WHITESPACE = /\s/
const SNIPPET_CHARS = 60

interface Candidate {
  readonly construct: AmbientConstruct
  readonly at: number
  readonly length: number
}

interface CallPattern {
  readonly construct: AmbientConstruct
  readonly pattern: RegExp
}

export function refuseAmbientAccess(program: string, options: AmbientGateOptions): void {
  if (options.allow) return
  const violation = findAmbientAccess(program)
  if (violation === undefined) return
  throw new Error(ambientAccessMessage(violation, options.bound))
}

export function findAmbientAccess(program: string): AmbientViolation | undefined {
  const masked = maskProgram(program)
  const candidate = earliestCandidate(masked)
  if (candidate === undefined) return undefined
  const position = positionOf(program, candidate.at)
  return {
    construct: candidate.construct,
    label: CONSTRUCT_LABELS[candidate.construct],
    snippet: snippetOf(program, masked, candidate),
    index: candidate.at,
    line: position.line,
    column: position.column,
  }
}

export function ambientAccessMessage(violation: AmbientViolation, bound: readonly string[]): string {
  return `[${AMBIENT_ACCESS_CODE}] ${violation.label} at line ${violation.line}, column ${violation.column}: \`${violation.snippet}\` is not available in a program. ${guidance(bound)}`
}

function guidance(bound: readonly string[]): string {
  const names = WRITABLE_TOOLS.filter(name => bound.includes(name))
  const aside = names.length === 0 ? '' : ` — ${names.map(name => `\`tools.${name}\``).join(', ')} —`
  return `Use the bound tools${aside} so the call goes through approval and the change is recorded.`
}

function earliestCandidate(masked: string): Candidate | undefined {
  const candidates: Candidate[] = []
  for (const rule of callPatterns()) {
    const match = rule.pattern.exec(masked)
    if (match !== null) candidates.push({ construct: rule.construct, at: match.index, length: match[0].length })
  }
  firstBare(masked, candidates, 'fetch', /\bfetch\s*\(/g)
  firstBare(masked, candidates, 'process', /\bprocess\b/g)
  return candidates.reduce<Candidate | undefined>((earliest, candidate) => (earliest === undefined || candidate.at < earliest.at ? candidate : earliest), undefined)
}

function callPatterns(): readonly CallPattern[] {
  return [
    { construct: 'import', pattern: /\bimport\s*\(/g },
    { construct: 'require', pattern: /\brequire\s*\(/g },
    { construct: 'eval', pattern: /\beval\s*\(/g },
    { construct: 'function', pattern: /\bnew\s+Function\b/g },
    { construct: 'child_process', pattern: /\bchild_process\b/g },
  ]
}

function firstBare(masked: string, candidates: Candidate[], construct: AmbientConstruct, pattern: RegExp): void {
  for (const match of masked.matchAll(pattern)) {
    const at = match.index ?? 0
    if (!isBare(masked, construct, at, match[0].length)) continue
    candidates.push({ construct, at, length: match[0].length })
    return
  }
}

function isBare(masked: string, construct: AmbientConstruct, at: number, length: number): boolean {
  if (previousSignificant(masked, at - 1) === '.') return false
  return construct !== 'process' || nextSignificant(masked, at + length) !== ':'
}

function previousSignificant(masked: string, from: number): string {
  for (let at = from; at >= 0; at -= 1) {
    const ch = masked[at] ?? ''
    if (!WHITESPACE.test(ch)) return ch
  }
  return ''
}

function nextSignificant(masked: string, from: number): string {
  for (let at = from; at < masked.length; at += 1) {
    const ch = masked[at] ?? ''
    if (!WHITESPACE.test(ch)) return ch
  }
  return ''
}

function snippetOf(program: string, masked: string, candidate: Candidate): string {
  const matched = masked
    .slice(candidate.at, candidate.at + candidate.length)
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\s*\($/, '(')
  if (!matched.endsWith('(')) return matched
  const argument = leadingStringArgument(program, candidate.at + candidate.length)
  return argument === undefined ? matched : `${matched}${argument})`
}

function leadingStringArgument(program: string, from: number): string | undefined {
  let at = from
  while (at < program.length && WHITESPACE.test(program[at] ?? '')) at += 1
  const quote = program[at] ?? ''
  if (quote !== "'" && quote !== '"' && quote !== '`') return undefined
  for (let end = at + 1; end < program.length; end += 1) {
    const ch = program[end] ?? ''
    if (ch === '\\') {
      end += 1
      continue
    }
    if (ch === '\n') return undefined
    if (ch !== quote) continue
    return clampSnippet(program.slice(at, end + 1))
  }
  return undefined
}

function clampSnippet(text: string): string {
  return text.length <= SNIPPET_CHARS ? text : `${text.slice(0, SNIPPET_CHARS - 1)}…`
}

interface Position {
  readonly line: number
  readonly column: number
}

function positionOf(program: string, index: number): Position {
  let line = 1
  let start = 0
  for (let at = 0; at < index; at += 1) {
    if (program[at] !== '\n') continue
    line += 1
    start = at + 1
  }
  return { line, column: index - start + 1 }
}

function maskProgram(program: string): string {
  const masked = program.split('')
  maskCode(program, masked, 0, false)
  return masked.join('')
}

function maskCode(program: string, masked: string[], from: number, stopAtBrace: boolean): number {
  let at = from
  let depth = 0
  let expectsValue = true
  while (at < program.length) {
    const ch = program[at] ?? ''
    const following = program[at + 1] ?? ''
    if (ch === '/' && following === '/') {
      at = blankLineComment(program, masked, at)
      continue
    }
    if (ch === '/' && following === '*') {
      at = blankBlockComment(program, masked, at)
      continue
    }
    if (ch === "'" || ch === '"') {
      at = blankString(program, masked, at, ch)
      expectsValue = false
      continue
    }
    if (ch === '`') {
      at = maskTemplate(program, masked, at)
      expectsValue = false
      continue
    }
    if (ch === '/' && expectsValue) {
      at = blankRegex(program, masked, at)
      expectsValue = false
      continue
    }
    if (ch === '{') {
      depth += 1
      at += 1
      expectsValue = true
      continue
    }
    if (ch === '}') {
      if (depth === 0 && stopAtBrace) return at
      depth = depth > 0 ? depth - 1 : 0
      at += 1
      expectsValue = false
      continue
    }
    if (IDENTIFIER_START.test(ch)) {
      const end = identifierEnd(program, at)
      expectsValue = VALUE_KEYWORDS.has(program.slice(at, end))
      at = end
      continue
    }
    if (DIGIT.test(ch) || (ch === '.' && DIGIT.test(following))) {
      at = numberEnd(program, at)
      expectsValue = false
      continue
    }
    if (ch === ')' || ch === ']') {
      at += 1
      expectsValue = false
      continue
    }
    if (ch === '.') {
      at += 1
      expectsValue = false
      continue
    }
    if (WHITESPACE.test(ch)) {
      at += 1
      continue
    }
    at += 1
    expectsValue = true
  }
  return at
}

function maskTemplate(program: string, masked: string[], from: number): number {
  blank(masked, from, from + 1)
  let at = from + 1
  while (at < program.length) {
    const ch = program[at] ?? ''
    if (ch === '\\') {
      blank(masked, at, at + 2)
      at += 2
      continue
    }
    if (ch === '`') {
      blank(masked, at, at + 1)
      return at + 1
    }
    if (ch === '$' && program[at + 1] === '{') {
      const close = maskCode(program, masked, at + 2, true)
      blank(masked, close, close + 1)
      at = close + 1
      continue
    }
    blank(masked, at, at + 1)
    at += 1
  }
  return at
}

function blankString(program: string, masked: string[], from: number, quote: string): number {
  let at = from + 1
  while (at < program.length) {
    const ch = program[at] ?? ''
    if (ch === '\\') {
      at += 2
      continue
    }
    if (ch === quote) {
      at += 1
      break
    }
    if (ch === '\n') break
    at += 1
  }
  blank(masked, from, at)
  return Math.min(at, program.length)
}

function blankLineComment(program: string, masked: string[], from: number): number {
  const newline = program.indexOf('\n', from)
  const end = newline === -1 ? program.length : newline
  blank(masked, from, end)
  return end
}

function blankBlockComment(program: string, masked: string[], from: number): number {
  const close = program.indexOf('*/', from + 2)
  const end = close === -1 ? program.length : close + 2
  blank(masked, from, end)
  return end
}

function blankRegex(program: string, masked: string[], from: number): number {
  let at = from + 1
  let inClass = false
  while (at < program.length) {
    const ch = program[at] ?? ''
    if (ch === '\\') {
      at += 2
      continue
    }
    if (ch === '\n') return from + 1
    if (inClass) {
      if (ch === ']') inClass = false
      at += 1
      continue
    }
    if (ch === '[') {
      inClass = true
      at += 1
      continue
    }
    if (ch !== '/') {
      at += 1
      continue
    }
    at += 1
    while (at < program.length && IDENTIFIER_PART.test(program[at] ?? '')) at += 1
    blank(masked, from, at)
    return at
  }
  return from + 1
}

function identifierEnd(program: string, from: number): number {
  let at = from + 1
  while (at < program.length && IDENTIFIER_PART.test(program[at] ?? '')) at += 1
  return at
}

function numberEnd(program: string, from: number): number {
  let at = from + 1
  while (at < program.length) {
    const ch = program[at] ?? ''
    if (!IDENTIFIER_PART.test(ch) && ch !== '.') break
    at += 1
  }
  return at
}

function blank(masked: string[], from: number, to: number): void {
  const stop = Math.min(to, masked.length)
  for (let at = Math.max(0, from); at < stop; at += 1) masked[at] = ' '
}
