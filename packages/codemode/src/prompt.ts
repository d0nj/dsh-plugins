import type { CatalogEntry } from './catalog.js'
import type { CatalogMode } from './config.js'
import type { PtcRuntimePort } from './ptc.js'

export type ProgramRuntime = Pick<PtcRuntimePort, 'retainsState' | 'executionInstructions'>

export interface CatalogFacts {
  readonly mode: CatalogMode
  readonly total: number
  readonly omitted: number
  readonly excluded: readonly string[]
}

export const ONLY_INSTRUCTION =
  '`run_code` is the program transport: a tool call naming any other tool fails, except the tools that are directly callable.'

const NO_DIRECT_INSTRUCTION = '`run_code` is the program transport: a tool call naming any other tool fails. Reach every other tool from inside the program.'

const EMPTY_CATALOG = 'This program has no tools bound other than `run_code`.'

const SEARCH_ONLY = 'Search-only mode: signatures are not inlined. Find a tool with `await catalog.search({ query })`, then expand its arguments with `await catalog.describe({ name })`.'

const DIRECT_HEADER = '### Directly callable\n\nThese stay available as normal tool calls and are also reachable from inside a program, subject to each tool\'s own caller rules.'
const PINNED_HEADER = '### Pinned signatures'
const FULL_HEADER = '### Full signatures'
const CATALOG_HEADER = '### Catalog'

const MCP_NAME = /^mcp__([a-z0-9][\w.-]*?)__/i

const AMBIENT_TOOL_NAMES = ['read', 'write', 'edit', 'grep', 'glob', 'pwsh'] as const

const FRESH_PROCESS = 'Each program is a fresh Node process with an empty `process.env`.'
const PERSISTED_PROCESS = 'Variables persist between calls for this agent because the runtime keeps one REPL per agent, and the host may reset it.'
const PERSISTED_STATE = 'Variables persist between calls for this agent, and the host may reset them.'

export interface AmbientPrompt {
  readonly allowed: boolean
  readonly bound: readonly string[]
}

const NO_AMBIENT: AmbientPrompt = { allowed: false, bound: [] }

export function directInstruction(direct: readonly string[]): string {
  if (direct.length === 0) return NO_DIRECT_INSTRUCTION
  return `${ONLY_INSTRUCTION} Call ${direct.map(name => `\`${name}\``).join(', ')} directly, as a normal tool call rather than from inside a program. Reach every other tool from inside the program.`
}

function describesItsOwnProcess(runtime: ProgramRuntime): boolean {
  return (runtime.executionInstructions?.trim() ?? '') !== ''
}

function processClause(runtime: ProgramRuntime, ambient: AmbientPrompt): string {
  const clause = ambientSentence(ambient)
  if (runtime.retainsState !== true) return `${FRESH_PROCESS} ${clause}`
  return `${describesItsOwnProcess(runtime) ? PERSISTED_STATE : PERSISTED_PROCESS} ${clause}`
}

function ambientSentence(ambient: AmbientPrompt): string {
  if (ambient.allowed) {
    return `Imports, the filesystem, the network and the process are reachable directly because \`allowAmbientAccess\` is enabled; prefer ${ambientTools(ambient.bound)} so the call goes through approval and the change is recorded.`
  }
  return `A program cannot import modules or reach the filesystem, the network or the process: use ${ambientTools(ambient.bound)} so the call goes through approval and the change is recorded.`
}

function ambientTools(bound: readonly string[]): string {
  const names = AMBIENT_TOOL_NAMES.filter(name => bound.includes(name))
  if (names.length === 0) return 'the bound tools'
  return `the bound tools — ${names.map(name => `\`tools.${name}\``).join(', ')} —`
}

export function callRules(runtime: ProgramRuntime, facts: CatalogFacts, ambient: AmbientPrompt = NO_AMBIENT): string {
  return `## Writing code for run_code

- ${discoveryClause(facts)}
- Match tools by capability, not by name. When you are unsure which tool fits, call \`await catalog.search({ query })\` with the user's own words: it matches tool names, descriptions, argument names, and argument docs. \`await catalog.describe({ name })\` expands one tool's arguments.
- Never conclude that a capability is missing because you do not recognise a name. Search first, then tell the user what exists.
- \`console.log(...)\` output comes back in \`logs\`; \`return\` produces the program's \`result\` and intermediate results stay out of the conversation.
- ${processClause(runtime, ambient)}
- Call tools as \`await tools.name(args)\`, or \`tools["my-tool"](args)\` for exotic names. Arguments must be lossless JSON; each call resolves to the tool's canonical JSON value.
- A failed call rejects with \`ToolCallError\`: \`toolName\` names the failed tool and \`message\` opens with a bracketed code — \`UNKNOWN_TOOL\` (not a bound tool), \`TOOL_ARGS\` (arguments rejected), \`APPROVAL_REJECTED\` (denied), \`TOOL_TIMEOUT\` (deadline passed), \`TOOL_FAILURE\` (the tool itself failed); \`try/catch\` it to continue, and a timeout or a denial says nothing about whether the tool exists.
- Within one program, independent read-only calls may overlap under \`Promise.all\` while mutating calls run alone, in submission order; separate programs can overlap, so do not rely on ordering across them. Await dependent work.`
}

function discoveryClause(facts: CatalogFacts): string {
  return [completenessClause(facts), exclusionClause(facts.excluded), 'The catalog reflects the current bound set, which can grow or shrink between calls.']
    .filter((part): part is string => part !== undefined)
    .join(' ')
}

function completenessClause(facts: CatalogFacts): string | undefined {
  if (facts.total === 0) return undefined
  if (facts.mode === 'search') {
    return `The catalog is not inlined in search mode, so \`catalog.search\` is the only way to see a name and signature for ${facts.total} bound tool${facts.total === 1 ? '' : 's'}.`
  }
  if (facts.omitted === 0) {
    return `Every tool this program can call is listed below, either as a directly callable tool or as a catalog entry carrying its signature.`
  }
  const listed = facts.total - facts.omitted
  const other = facts.omitted === 1
    ? 'the other 1 was omitted by the `maxInlineBytes` budget, and `catalog.search` finds it.'
    : `the other ${facts.omitted} were omitted by the \`maxInlineBytes\` budget, and \`catalog.search\` finds them.`
  return `${listed} of ${facts.total} tools are listed below; ${other}`
}

function exclusionClause(excluded: readonly string[]): string | undefined {
  if (excluded.length === 0) return undefined
  const names = excluded.map(name => `\`${name}\``).join(', ')
  return `${names} ${excluded.length === 1 ? 'is' : 'are'} excluded from programs: such a tool stays bound to the agent, but it is reachable neither directly nor from inside a program.`
}

export function describeCensus(entries: readonly CatalogEntry[]): string {
  const count = entries.length
  const servers = new Map<string, number>()
  let uncategorized = 0
  for (const entry of entries) {
    const server = mcpServerOf(entry.name)
    if (server === undefined) uncategorized += 1
    else servers.set(server, (servers.get(server) ?? 0) + 1)
  }
  const total = `${count} tool${count === 1 ? '' : 's'} bound`
  if (servers.size === 0) return `${total}.`
  const groups = [...servers].sort((left, right) => (right[1] === left[1] ? compareText(left[0], right[0]) : right[1] - left[1]))
  const parts = [`MCP servers: ${groups.map(([name, size]) => `${name} (${size})`).join(', ')}`]
  if (uncategorized > 0) parts.push(`other tools: ${uncategorized}`)
  return `${total}; ${parts.join('; ')}.`
}

export function renderCatalog(entries: readonly CatalogEntry[], mode: CatalogMode, maxInlineBytes: number): string {
  return layoutCatalog(entries, mode, maxInlineBytes, []).text
}

export function renderSections(entries: readonly CatalogEntry[], mode: CatalogMode, maxInlineBytes: number, runtime: ProgramRuntime, excluded: readonly string[] = [], allowAmbientAccess = false): string {
  const layout = layoutCatalog(entries, mode, maxInlineBytes, excluded)
  const ambient: AmbientPrompt = { allowed: allowAmbientAccess, bound: entries.map(entry => entry.name) }
  return `${callRules(runtime, layout.facts, ambient)}\n\n${layout.text}`
}

interface CatalogLayout {
  readonly text: string
  readonly facts: CatalogFacts
}

function layoutCatalog(entries: readonly CatalogEntry[], mode: CatalogMode, maxInlineBytes: number, excluded: readonly string[]): CatalogLayout {
  const factsOf = (omitted: number): CatalogFacts => ({ mode, total: entries.length, omitted, excluded })
  if (entries.length === 0) return { text: EMPTY_CATALOG, facts: factsOf(0) }
  const census = describeCensus(entries)
  if (mode === 'search') return { text: `${census}\n\n${SEARCH_ONLY}`, facts: factsOf(0) }
  const rendered = renderEntries(entries, mode, maxInlineBytes)
  return { text: `${census}\n\n${rendered.text}`, facts: factsOf(rendered.omitted) }
}

interface RenderedEntries {
  readonly text: string
  readonly omitted: number
}

function renderEntries(entries: readonly CatalogEntry[], mode: CatalogMode, maxInlineBytes: number): RenderedEntries {
  const ordered = priorityOrder(entries)
  const lines = ordered.map(indexLine)
  const suffix = suffixBytes(lines)
  const budget = new ByteBudget(maxInlineBytes)
  const direct = new Bucket(DIRECT_HEADER, 2)
  const pinned = new Bucket(PINNED_HEADER, 2)
  const rest = new Bucket(FULL_HEADER, 2)
  const index = new Bucket(CATALOG_HEADER, 1)
  let omitted = 0
  ordered.forEach((entry, at) => {
    const target = entry.direct ? direct : mode === 'hybrid' && entry.pinned ? pinned : rest
    const line = lines[at] ?? ''
    const detailFirst = mode === 'full' || entry.direct || entry.pinned
    if (detailFirst) {
      const reserved = index.reserve(at + 1, suffix)
      if (budget.remaining() - target.cost(entry.detail) >= reserved) {
        target.place(entry.detail, budget)
        return
      }
    }
    if (index.fits(line, budget)) index.place(line, budget)
    else omitted += 1
  })
  const parts = [direct, pinned, rest]
    .map(bucket => bucket.render())
    .filter((text): text is string => text !== undefined)
  if (omitted > 0) parts.push(omittedNote(omitted))
  const listed = index.render()
  if (listed !== undefined) parts.push(listed)
  return { text: parts.join('\n\n'), omitted }
}

function suffixBytes(lines: readonly string[]): readonly number[] {
  const suffix = new Array<number>(lines.length + 1).fill(0)
  for (let at = lines.length - 1; at >= 0; at -= 1) {
    suffix[at] = (suffix[at + 1] ?? 0) + 1 + byteLength(lines[at] ?? '')
  }
  return suffix
}

function priorityOrder(entries: readonly CatalogEntry[]): readonly CatalogEntry[] {
  const direct = entries.filter(entry => entry.direct)
  const pinned = entries.filter(entry => entry.pinned && !entry.direct)
  const rest = entries.filter(entry => !entry.direct && !entry.pinned)
  return [...direct, ...pinned, ...rest]
}

function mcpServerOf(name: string): string | undefined {
  const server = MCP_NAME.exec(name)?.[1]
  return server === undefined || server === '' ? undefined : server
}

class Bucket {
  readonly #header: string
  readonly #separatorBytes: number
  readonly #items: string[] = []
  #open = false

  constructor(header: string, separatorBytes: number) {
    this.#header = header
    this.#separatorBytes = separatorBytes
  }

  cost(text: string): number {
    return (this.#open ? this.#separatorBytes : byteLength(this.#header) + 4) + byteLength(text)
  }

  fits(text: string, budget: ByteBudget): boolean {
    return budget.fits(this.cost(text))
  }

  place(text: string, budget: ByteBudget): void {
    budget.spend(this.cost(text))
    this.#items.push(text)
    this.#open = true
  }

  reserve(from: number, suffix: readonly number[]): number {
    return (this.#open ? 0 : byteLength(this.#header) + 4) + (suffix[from] ?? 0)
  }

  render(): string | undefined {
    if (this.#items.length === 0) return undefined
    return `${this.#header}\n\n${this.#items.join(this.#separatorBytes === 2 ? '\n\n' : '\n')}`
  }
}

class ByteBudget {
  #used = 0
  readonly #max: number

  constructor(maxInlineBytes: number) {
    this.#max = Math.max(0, maxInlineBytes)
  }

  fits(cost: number): boolean {
    return this.remaining() >= cost
  }

  spend(cost: number): void {
    this.#used += cost
  }

  remaining(): number {
    return this.#max - this.#used
  }
}

function omittedNote(count: number): string {
  return `(${count} tool${count === 1 ? '' : 's'} omitted by the maxInlineBytes budget; call \`catalog.search\` to find them.)`
}

function indexLine(entry: CatalogEntry): string {
  return entry.summary === '' ? `- ${entry.indexSignature}` : `- ${entry.indexSignature} — ${entry.summary}`
}

function byteLength(text: string): number {
  return Buffer.byteLength(text, 'utf8')
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}
