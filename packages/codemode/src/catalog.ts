export interface CatalogTool {
  readonly name: string
  readonly description: string
  readonly parameters: Record<string, unknown>
  readonly output?: unknown
}

export interface CatalogFilters {
  readonly pinned: readonly string[]
  readonly direct: readonly string[]
  readonly exclude: readonly string[]
}

export interface CatalogEntry {
  readonly name: string
  readonly summary: string
  readonly signature: string
  readonly indexSignature: string
  readonly schemaBlock: string
  readonly argumentDocs: string
  readonly parameterNames: string
  readonly detail: string
  readonly pinned: boolean
  readonly direct: boolean
}

export interface SignatureOptions {
  readonly inlineDocs?: boolean
}

export interface SearchHit {
  readonly name: string
  readonly signature: string
  readonly summary: string
}

const UNTYPED = 'JsonValue'
const MAX_DEPTH = 12
const CAPABILITY_CHARS = 260
const FIRST_SENTENCE_CHARS = 400
const CUE_TAIL_CHARS = 200
const MIN_CUE_CHARS = 24
const PARAMETER_DOC_CHARS = 48
const PARAMETER_DESCRIPTION_CHARS = 160
const ARGUMENT_DOC_SCORE = 15
const PARAMETER_NAME_SCORE = 20
const PARAMETER_NAME_PREFIX_SCORE = 10
const TOKEN_SEPARATOR = /[-_.\s]+/
const CUE = /^(?:Use this|Use when|Use for|Prefer|Do not use)\b/i
const SENTENCE_END = /[.!?](?=\s+[A-Z0-9`"'([])/g
const CLAUSE_END = /[,;.]\s+(?=[A-Z0-9`])| — | \(/g
const ABBREVIATION_TAIL = /(?:\b(?:e\.g|i\.e|etc|vs|cf|approx|fig)|[A-Za-z0-9]\.[A-Za-z0-9])$/i

export function buildCatalog(tools: readonly CatalogTool[], filters: CatalogFilters): CatalogEntry[] {
  const entries: CatalogEntry[] = []
  for (const tool of tools) {
    if (tool.name === 'run_code' || filters.exclude.includes(tool.name)) continue
    const signature = renderSignature(tool.name, tool.parameters, tool.output)
    const schemaBlock = renderSchemaBlock(tool.parameters)
    const summary = summarizeDescription(tool.description)
    const detail = summary === '' ? `${signature}\n${schemaBlock}` : `${signature}\n${summary}\n${schemaBlock}`
    entries.push({
      name: tool.name,
      summary,
      signature,
      indexSignature: renderSignature(tool.name, tool.parameters, tool.output, { inlineDocs: true }),
      schemaBlock,
      argumentDocs: collectArgumentDocs(tool.parameters),
      parameterNames: collectParameterNames(tool.parameters),
      detail,
      pinned: filters.pinned.includes(tool.name),
      direct: filters.direct.includes(tool.name),
    })
  }
  return entries.sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0))
}

export function renderSignature(name: string, parameters: Record<string, unknown>, output: unknown, options: SignatureOptions = {}): string {
  const properties = isRecord(parameters.properties) ? parameters.properties : {}
  const required = new Set(Array.isArray(parameters.required) ? parameters.required.filter((key): key is string => typeof key === 'string') : [])
  const parametersText = Object.entries(properties)
    .map(([key, node]) => {
      const optional = required.has(key) ? '' : '?'
      return `${propertyName(key)}${optional}: ${jsonSchemaToTs(node, 1)}${inlineDoc(node, options.inlineDocs === true)}`
    })
    .join(', ')
  const outputText = output === undefined ? UNTYPED : jsonSchemaToTs(output, 1)
  return `${propertyName(name)}(${parametersText}) => ${outputText}`
}

export function summarizeDescription(text: string): string {
  const sentences = splitSentences(text)
  const selected: string[] = []
  let paragraphChars = 0
  for (const sentence of sentences) {
    if (sentence.paragraph > 0) break
    const head = clamp(sentence.text, FIRST_SENTENCE_CHARS)
    const cost = (selected.length === 0 ? 0 : 1) + head.length
    if (selected.length > 0 && paragraphChars + cost > CAPABILITY_CHARS) break
    selected.push(head)
    paragraphChars += cost
  }
  const headCount = selected.length
  let cueChars = 0
  for (const sentence of sentences.slice(headCount)) {
    if (!CUE.test(sentence.text)) continue
    const room = CUE_TAIL_CHARS - cueChars - 1
    if (room < MIN_CUE_CHARS) break
    const cue = clamp(sentence.text, room)
    selected.push(cue)
    cueChars += 1 + cue.length
  }
  return selected.join(' ')
}

export function renderSchemaBlock(parameters: Record<string, unknown>): string {
  const properties = isRecord(parameters.properties) ? parameters.properties : {}
  const required = new Set(Array.isArray(parameters.required) ? parameters.required.filter((key): key is string => typeof key === 'string') : [])
  const lines = Object.entries(properties).map(([key, node]) => {
    const description = isRecord(node) && typeof node.description === 'string' ? ` — ${firstSentence(node.description, PARAMETER_DESCRIPTION_CHARS)}` : ''
    const optional = required.has(key) ? '' : '?'
    return `    ${propertyName(key)}${optional}: ${jsonSchemaToTs(node, 2)}${description}`
  })
  return lines.length === 0 ? '  (no arguments)' : lines.join('\n')
}

function collectArgumentDocs(parameters: Record<string, unknown>): string {
  const properties = isRecord(parameters.properties) ? parameters.properties : {}
  return Object.values(properties)
    .map(node => (isRecord(node) && typeof node.description === 'string' ? node.description : ''))
    .filter(text => text !== '')
    .join(' ')
}

function collectParameterNames(parameters: Record<string, unknown>): string {
  const properties = isRecord(parameters.properties) ? parameters.properties : {}
  return Object.keys(properties).join(' ')
}

export function searchCatalog(entries: readonly CatalogEntry[], query: string, limit: number): SearchHit[] {
  const bounded = Math.max(1, limit)
  const normalized = query.trim().toLowerCase()
  if (normalized === '') {
    return entries.slice(0, bounded).map(toHit)
  }
  const terms = normalized.split(/\s+/).filter(term => term !== '')
  const scored: Array<{ entry: CatalogEntry; score: number }> = []
  for (const entry of entries) {
    const score = scoreEntry(entry, normalized, terms)
    if (score > 0) scored.push({ entry, score })
  }
  scored.sort((left, right) => (right.score === left.score ? compareNames(left.entry, right.entry) : right.score - left.score))
  return scored.slice(0, bounded).map(match => toHit(match.entry))
}

export function describeCatalogEntry(entries: readonly CatalogEntry[], name: string): string | undefined {
  const entry = entries.find(candidate => candidate.name === name)
  return entry === undefined ? undefined : `${entry.signature}\n${entry.schemaBlock}`
}

export function jsonSchemaToTs(node: unknown, depth = 0): string {
  if (depth > MAX_DEPTH || !isRecord(node)) return UNTYPED
  if (Array.isArray(node.oneOf)) {
    const branches = node.oneOf.map(branch => jsonSchemaToTs(branch, depth + 1))
    return branches.length === 0 ? UNTYPED : [...new Set(branches)].join(' | ')
  }
  if (Array.isArray(node.enum)) {
    const literals = node.enum.map(literal => JSON.stringify(literal))
    return literals.length === 0 ? UNTYPED : literals.join(' | ')
  }
  if (node.const !== undefined) return JSON.stringify(node.const)
  const type = typeof node.type === 'string' ? node.type : undefined
  if (type === 'string') return 'string'
  if (type === 'number' || type === 'integer') return 'number'
  if (type === 'boolean') return 'boolean'
  if (type === 'null') return 'null'
  if (type === 'json') return UNTYPED
  if (type === 'array' || (type === undefined && node.items !== undefined)) return `${wrapUnion(jsonSchemaToTs(node.items, depth + 1))}[]`
  if (type === 'object' || isRecord(node.properties)) {
    const properties = isRecord(node.properties) ? node.properties : {}
    const required = new Set(Array.isArray(node.required) ? node.required.filter((key): key is string => typeof key === 'string') : [])
    const members = Object.entries(properties).map(([key, value]) => {
      const optional = required.has(key) ? '' : '?'
      return `${propertyName(key)}${optional}: ${jsonSchemaToTs(value, depth + 1)}`
    })
    const open = node.additionalProperties === true ? ['[key: string]: JsonValue'] : []
    const body = [...members, ...open].join('; ')
    return body === '' ? 'Record<string, never>' : `{ ${body} }`
  }
  return UNTYPED
}

function scoreEntry(entry: CatalogEntry, normalized: string, terms: readonly string[]): number {
  const name = entry.name.toLowerCase()
  const summary = entry.summary.toLowerCase()
  const argumentDocs = entry.argumentDocs.toLowerCase()
  let score = 0
  if (name === normalized) score += 1_000
  else if (name.startsWith(normalized)) score += 500
  else if (name.includes(normalized)) score += 300
  const nameTokens = tokensOf(entry.name)
  const parameterTokens = tokensOf(entry.parameterNames)
  for (const term of terms) {
    score += tokenScore(nameTokens, term, 80, 60)
    if (summary.includes(term)) score += 30
    score += tokenScore(parameterTokens, term, PARAMETER_NAME_SCORE, PARAMETER_NAME_PREFIX_SCORE)
    if (argumentDocs.includes(term)) score += ARGUMENT_DOC_SCORE
  }
  if (score > 0 && entry.pinned) score += 10
  if (score > 0 && entry.direct) score += 5
  return score
}

function tokensOf(text: string): readonly string[] {
  return text.toLowerCase().split(TOKEN_SEPARATOR).filter(token => token !== '')
}

function tokenScore(tokens: readonly string[], term: string, exact: number, prefix: number): number {
  if (tokens.includes(term)) return exact
  return tokens.some(token => token.startsWith(term)) ? prefix : 0
}

function compareNames(left: CatalogEntry, right: CatalogEntry): number {
  return left.name < right.name ? -1 : left.name > right.name ? 1 : 0
}

function toHit(entry: CatalogEntry): SearchHit {
  return { name: entry.name, signature: entry.signature, summary: entry.summary }
}

interface Sentence {
  readonly text: string
  readonly paragraph: number
}

function splitSentences(text: string): Sentence[] {
  const sentences: Sentence[] = []
  let paragraph = 0
  for (const block of text.replace(/\r\n?/g, '\n').split(/\n\s*\n/)) {
    const collapsed = block.replace(/\s+/g, ' ').trim()
    if (collapsed === '') continue
    for (const piece of splitOnSentenceEnds(collapsed)) {
      const sentence = piece.trim()
      if (sentence !== '') sentences.push({ text: sentence, paragraph })
    }
    paragraph += 1
  }
  return sentences
}

function splitOnSentenceEnds(text: string): string[] {
  const pieces: string[] = []
  let start = 0
  for (const match of text.matchAll(SENTENCE_END)) {
    if (isAbbreviationEnd(text.slice(start, match.index))) continue
    pieces.push(text.slice(start, match.index + 1))
    start = match.index + 1
  }
  if (start < text.length) pieces.push(text.slice(start))
  return pieces
}

function isAbbreviationEnd(text: string): boolean {
  return ABBREVIATION_TAIL.test(text)
}

function firstSentence(text: string, cap: number): string {
  return clamp(splitSentences(text)[0]?.text ?? '', cap)
}

function firstClause(text: string): string {
  const collapsed = text.replace(/\s+/g, ' ').trim()
  for (const match of collapsed.matchAll(CLAUSE_END)) {
    if (isAbbreviationEnd(collapsed.slice(0, match.index))) continue
    return collapsed.slice(0, match.index).trim()
  }
  return collapsed
}

function clamp(text: string, cap: number): string {
  if (text.length <= cap) return text
  const cut = text.slice(0, cap - 1)
  const space = cut.lastIndexOf(' ')
  return `${(space > cap / 2 ? cut.slice(0, space) : cut).trimEnd()}…`
}

function inlineDoc(node: unknown, enabled: boolean): string {
  if (!enabled || !isRecord(node) || typeof node.description !== 'string') return ''
  const doc = clamp(firstClause(node.description).replace(/\*\//g, '* /'), PARAMETER_DOC_CHARS)
  return doc === '' ? '' : ` /* ${doc} */`
}

function propertyName(name: string): string {
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name) ? name : JSON.stringify(name)
}

function wrapUnion(text: string): string {
  return text.includes(' | ') ? `(${text})` : text
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
