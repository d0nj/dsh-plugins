import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { buildCatalog } from './catalog.js'
import type { CatalogEntry, CatalogTool } from './catalog.js'
import { Config, resolveSettings } from './config.js'
import type { CatalogMode } from './config.js'
import { TOOL_FAILURE_CODES } from './dispatch.js'
import { ONLY_INSTRUCTION, callRules, describeCensus, directInstruction, renderCatalog, renderSections } from './prompt.js'
import type { CatalogFacts, ProgramRuntime } from './prompt.js'

const TOOLS = [
  {
    name: 'alpha',
    description: 'Alpha tool. Second sentence here.',
    parameters: { type: 'object', properties: { a: { type: 'string', description: 'Alpha argument, explained.' } }, required: ['a'] },
  },
  { name: 'beta', description: 'Beta tool.', parameters: { type: 'object', properties: { b: { type: 'number' } } } },
  { name: 'gamma', description: 'Gamma tool.', parameters: { type: 'object', properties: {} } },
]

const ENTRIES = buildCatalog(TOOLS, { pinned: ['beta'], direct: ['gamma'], exclude: [] })

function facts(mode: CatalogMode, total: number, omitted: number, excluded: readonly string[] = []): CatalogFacts {
  return { mode, total, omitted, excluded }
}

const RULES = callRules({}, facts('hybrid', ENTRIES.length, 0))

function fixtureTools(count: number): CatalogTool[] {
  return Array.from({ length: count }, (_, n) => ({
    name: `fs_read_${n}`,
    description: `Read file ${n} from disk.\n\nUse this when the path of file ${n} is already known.`,
    parameters: { type: 'object', properties: { path: { type: 'string', description: `Path of file ${n}.` } }, required: ['path'] },
  }))
}

function longestIndexBytes(entries: readonly CatalogEntry[]): number {
  return Math.max(...entries.map(entry => Buffer.byteLength(`- ${entry.indexSignature} — ${entry.summary}`, 'utf8')))
}

function elisionMarker(text: string): string {
  return /\([^)]*omitted[^)]*\)/.exec(text)?.[0] ?? ''
}

function omittedCount(text: string): number {
  return Number(/(\d+) tools? omitted by the maxInlineBytes budget/.exec(text)?.[1] ?? Number.NaN)
}

function indexLineBytes(entry: CatalogEntry): number {
  return Buffer.byteLength(`- ${entry.indexSignature} — ${entry.summary}`, 'utf8')
}

function bodyBytes(text: string, census: string): number {
  return Buffer.byteLength(text.slice(census.length + 2), 'utf8')
}

describe('describeCensus', () => {
  const NO_FILTERS = { pinned: [], direct: [], exclude: [] }
  const tool = (name: string): CatalogTool => ({ name, description: 'Does it.', parameters: { type: 'object', properties: {} } })
  const censusOf = (...names: string[]): string => describeCensus(buildCatalog(names.map(tool), NO_FILTERS))

  it('states the total alone when no MCP server is bound', () => {
    assert.equal(censusOf('fs_read', 'fs_write', 'web_search'), '3 tools bound.')
  })

  it('uses the singular for one tool', () => {
    assert.equal(censusOf('browser'), '1 tool bound.')
  })

  it('lists MCP servers and counts every other tool separately', () => {
    assert.equal(
      censusOf('create_goal', 'get_weather', 'mcp__github__search', 'mcp__github__get_issue', 'mcp__context7__query'),
      '5 tools bound; MCP servers: github (2), context7 (1); other tools: 2.',
    )
  })

  it('separates MCP servers instead of collapsing them into one namespace', () => {
    assert.equal(censusOf('mcp__a__b', 'mcp__c__d'), '2 tools bound; MCP servers: a (1), c (1).')
  })

  it('keeps underscores inside an MCP server name', () => {
    assert.equal(
      censusOf('mcp__my_server__do_thing', 'mcp__my_server__x', 'read'),
      '3 tools bound; MCP servers: my_server (2); other tools: 1.',
    )
  })

  it('never treats an underscore-only segment as a server name', () => {
    assert.equal(censusOf('mcp____x'), '1 tool bound.')
  })

  it('never turns a verb prefix into a namespace', () => {
    const census = censusOf('create_goal', 'get_session', 'send_message', 'wait_for_agent', 'working_directory')
    assert.equal(census, '5 tools bound.')
    assert.doesNotMatch(census, /\b(?:create|get|send|wait|working) \(/)
  })

  it('never emits a bucket named tools or a blank name', () => {
    const census = censusOf('_hidden', '_', 'read', 'read_file')
    assert.equal(census, '4 tools bound.')
    assert.doesNotMatch(census, /tools \(/)
    assert.doesNotMatch(census, /\s\(/)
  })
})

describe('renderCatalog', () => {
  it('keeps the census, the direct blocks, and the pinned signatures', () => {
    const text = renderCatalog(ENTRIES, 'hybrid', 24_000)
    assert.match(text, /^3 tools bound\./)
    assert.match(text, /### Directly callable\n\nThese stay available as normal tool calls and are also reachable from inside a program, subject to each tool's own caller rules\.\n\ngamma\(\) => JsonValue\nGamma tool\./)
    assert.match(text, /### Pinned signatures\n\nbeta\(b\?: number\) => JsonValue\nBeta tool\./)
    assert.ok(text.indexOf('### Directly callable') < text.indexOf('### Pinned signatures'))
    assert.ok(text.indexOf('### Pinned signatures') < text.indexOf('### Catalog'))
  })

  it('carries capability text and per-argument docs on index lines', () => {
    const text = renderCatalog(ENTRIES, 'hybrid', 24_000)
    assert.match(text, /- alpha\(a: string \/\* Alpha argument, explained\. \*\/\) => JsonValue — Alpha tool\. Second sentence here\./)
    assert.doesNotMatch(text, /^- gamma/m)
  })

  it('renders no direct section when no direct tool is bound', () => {
    const entries = buildCatalog(TOOLS, { pinned: [], direct: [], exclude: [] })
    assert.doesNotMatch(renderCatalog(entries, 'hybrid', 24_000), /### Directly callable/)
  })

  it('renders only the census in search mode', () => {
    const text = renderCatalog(ENTRIES, 'search', 24_000)
    assert.match(text, /^3 tools bound\./)
    assert.match(text, /Search-only mode: signatures are not inlined\./)
    assert.doesNotMatch(text, /alpha\(/)
    assert.doesNotMatch(text, /### Catalog/)
  })

  it('renders the capability text of every tool it inlines in full mode', () => {
    const entries = buildCatalog(fixtureTools(6), { pinned: [], direct: [], exclude: [] })
    const text = renderCatalog(entries, 'full', 24_000)
    assert.doesNotMatch(text, /### Catalog/)
    const cueTools = entries.filter(entry => /Use this when/.test(entry.summary))
    assert.equal(cueTools.length, 6)
    for (const entry of cueTools) {
      assert.equal(text.split(entry.summary).length - 1, 1, `${entry.name} carries its summary exactly once`)
    }
    assert.equal(text.split('Use this when the path of file').length - 1, 6)
  })

  it('renders every signature in full mode within budget', () => {
    const text = renderCatalog(ENTRIES, 'full', 24_000)
    assert.match(text, /### Full signatures/)
    assert.match(text, /alpha\(a: string\) => JsonValue\nAlpha tool\. Second sentence here\./)
    assert.match(text, /beta\(b\?: number\) => JsonValue\nBeta tool\./)
    assert.doesNotMatch(text, /omitted by the maxInlineBytes budget/)
    assert.doesNotMatch(text, /### Catalog/)
  })

  it('omits entries that cannot fit and names the count in a marker', () => {
    const text = renderCatalog(ENTRIES, 'full', 10)
    assert.match(text, /^3 tools bound\./)
    assert.match(text, /\(3 tools omitted by the maxInlineBytes budget; call `catalog\.search` to find them\.\)/)
    assert.doesNotMatch(text, /### Catalog/)
    assert.doesNotMatch(text, /alpha\(/)
  })

  it('demotes a pinned entry that does not fit to its index line', () => {
    const entries = buildCatalog(
      [
        { name: 'aaa_big', description: 'Big tool.', parameters: { type: 'object', properties: { p: { type: 'string', description: `${'x'.repeat(200)}.` } } } },
        { name: 'zzz_beta', description: 'Beta tool.', parameters: { type: 'object', properties: { b: { type: 'number' } } } },
      ],
      { pinned: ['aaa_big', 'zzz_beta'], direct: [], exclude: [] },
    )
    const text = renderCatalog(entries, 'hybrid', 300)
    assert.match(text, /### Pinned signatures\n\nzzz_beta\(b\?: number\) => JsonValue/)
    assert.match(text, /^- aaa_big\(/m)
    assert.doesNotMatch(text, /omitted by the maxInlineBytes budget/)
  })

  it('keeps index lines inside the byte budget shared with detail blocks', () => {
    const entries = buildCatalog(fixtureTools(100), { pinned: [], direct: [], exclude: [] })
    const budget = 2_000
    const census = describeCensus(entries)
    const text = renderCatalog(entries, 'hybrid', budget)
    const marker = elisionMarker(text)
    assert.ok(marker !== '', 'over-budget index lists are elided with a marker')
    assert.ok(bodyBytes(text, census) <= budget + longestIndexBytes(entries) + Buffer.byteLength(marker, 'utf8') + 2, `index section is ${bodyBytes(text, census)} bytes at a ${budget}-byte budget`)
    const indexed = (text.match(/^- /gm) ?? []).length
    assert.ok(indexed < entries.length, 'some tools had to be elided')
    assert.match(marker, /\d+ tools omitted by the maxInlineBytes budget; call `catalog\.search` to find them\./)
  })

  it('bounds a pathological description inside a small budget', () => {
    const entries = buildCatalog(
      Array.from({ length: 20 }, (_, n) => ({
        name: `fs_read_${n}`,
        description: `${'d'.repeat(600)}. Use this when desperate. Use this again when very desperate indeed.`,
        parameters: { type: 'object', properties: {} },
      })),
      { pinned: [], direct: [], exclude: [] },
    )
    const budget = 1_000
    const census = describeCensus(entries)
    const text = renderCatalog(entries, 'hybrid', budget)
    const marker = elisionMarker(text)
    assert.ok(marker !== '')
    assert.ok(bodyBytes(text, census) <= budget + longestIndexBytes(entries) + Buffer.byteLength(marker, 'utf8') + 2, `index section is ${bodyBytes(text, census)} bytes at a ${budget}-byte budget`)
  })

  it('compares the budget in UTF-8 bytes', () => {
    const entries = buildCatalog(
      [{ name: 'wide', description: 'Wide tool.', parameters: { type: 'object', properties: { q: { type: 'string', description: 'é'.repeat(60) } } } }],
      { pinned: ['wide'], direct: [], exclude: [] },
    )
    const detail = entries[0]?.detail ?? ''
    assert.ok(Buffer.byteLength(detail, 'utf8') > detail.length)
    const slack = 64
    assert.doesNotMatch(renderCatalog(entries, 'full', detail.length + slack), /### Full signatures/)
    assert.match(renderCatalog(entries, 'full', Buffer.byteLength(detail, 'utf8') + slack), /### Full signatures/)
  })

  it('states the empty case truthfully', () => {
    const text = renderCatalog([], 'hybrid', 100)
    assert.equal(text, 'This program has no tools bound other than `run_code`.')
    assert.doesNotMatch(text, /No tools are bound/)
  })
})

describe('renderSections with the all preset', () => {
  it('inlines every bound tool with its description', () => {
    const settings = resolveSettings(Config({ preset: 'all' }), { warn: () => {} })
    const entries = buildCatalog(fixtureTools(40), { pinned: settings.pinned, direct: settings.direct, exclude: settings.exclude })
    const text = renderSections(entries, settings.mode, settings.maxInlineBytes, {})
    assert.match(text, /### Full signatures/)
    assert.doesNotMatch(text, /### Catalog/)
    assert.doesNotMatch(text, /### Directly callable/)
    assert.match(text, /Every tool this program can call is listed below/)
    assert.equal(entries.length, 40)
    for (const entry of entries) {
      assert.equal(text.split(entry.detail).length - 1, 1, `${entry.name} is inlined once with its description`)
    }
  })

  it('drops the detail sections wholesale under the reserve guard', () => {
    const entries = buildCatalog(fixtureTools(200), { pinned: [], direct: ['fs_read_0'], exclude: [] })
    const instruction = directInstruction(['fs_read_0'])
    const text = renderSections(entries, 'full', 24_000, {})
    assert.doesNotMatch(text, /### Full signatures/)
    assert.doesNotMatch(text, /### Directly callable/)
    assert.match(text, /### Catalog/)
    assert.match(text, /omitted by the maxInlineBytes budget/)
    assert.match(instruction, /Call `fs_read_0` directly/)
    assert.doesNotMatch(instruction, /below/)
  })
})

describe('renderSections', () => {
  it('prefixes the program rules and the catalog', () => {
    const text = renderSections(ENTRIES, 'hybrid', 24_000, {})
    assert.match(text, /## Writing code for run_code/)
    assert.match(text, /await catalog\.search\(\{ query \}\)/)
    assert.match(text, /### Catalog/)
  })

  it('claims completeness when every tool is rendered', () => {
    const text = renderSections(ENTRIES, 'hybrid', 24_000, {})
    assert.match(text, /Every tool this program can call is listed below, either as a directly callable tool or as a catalog entry carrying its signature\./)
    assert.doesNotMatch(text, /omitted by the maxInlineBytes budget/)
  })

  it('claims completeness in full mode when every block is rendered', () => {
    const text = renderSections(ENTRIES, 'full', 24_000, {})
    assert.match(text, /Every tool this program can call is listed below/)
    assert.doesNotMatch(text, /omitted by the maxInlineBytes budget/)
  })

  it('counts what it omitted instead of claiming completeness', () => {
    for (const mode of ['hybrid', 'full'] as const) {
      const text = renderSections(ENTRIES, mode, 10, {})
      assert.doesNotMatch(text, /Every tool this program can call is listed below/, mode)
      const listed = /(\d+) of (\d+) tools are listed below/.exec(text)
      assert.ok(listed !== null, `${mode} states how many tools are listed`)
      assert.equal(Number(listed[1]) + omittedCount(text), Number(listed[2]), `${mode} counts add up`)
    }
  })

  it('never shows an omission note without the matching listed count', () => {
    for (const budget of [10, 120, 300, 900]) {
      for (const mode of ['hybrid', 'full'] as const) {
        const text = renderSections(ENTRIES, mode, budget, {})
        if (!text.includes('omitted by the maxInlineBytes budget')) {
          assert.match(text, /Every tool this program can call is listed below/, `${mode} at ${budget} bytes`)
          continue
        }
        const listed = /(\d+) of (\d+) tools are listed below/.exec(text)
        assert.ok(listed !== null, `${mode} at ${budget} bytes pairs the note with a count`)
        assert.equal(Number(listed[1]) + omittedCount(text), Number(listed[2]), `${mode} at ${budget} bytes`)
      }
    }
  })

  it('states that search mode inlines no signatures instead of claiming a listing', () => {
    const text = renderSections(ENTRIES, 'search', 24_000, {})
    assert.match(text, /The catalog is not inlined in search mode, so `catalog\.search` is the only way to see a name and signature for 3 bound tools\./)
    assert.doesNotMatch(text, /listed below/)
    assert.doesNotMatch(text, /### Catalog/)
    assert.match(text, /Search-only mode: signatures are not inlined\./)
  })

  it('keeps the instruction free of a section that search mode does not render', () => {
    const entries = buildCatalog(TOOLS, { pinned: [], direct: ['gamma'], exclude: [] })
    const instruction = directInstruction(['gamma'])
    const text = renderSections(entries, 'search', 24_000, {})
    assert.match(instruction, /Call `gamma` directly/)
    assert.doesNotMatch(instruction, /below/)
    assert.doesNotMatch(text, /### Directly callable/)
    assert.match(text, /Search-only mode/)
  })

  it('uses the singular when exactly one tool is omitted', () => {
    const ordered = [
      ...ENTRIES.filter(entry => entry.direct),
      ...ENTRIES.filter(entry => entry.pinned && !entry.direct),
      ...ENTRIES.filter(entry => !entry.direct && !entry.pinned),
    ]
    const first = ordered[0]
    const second = ordered[1]
    assert.ok(first !== undefined && second !== undefined)
    const budget = Buffer.byteLength('### Catalog', 'utf8') + 4 + indexLineBytes(first) + 1 + indexLineBytes(second)
    const text = renderSections(ENTRIES, 'full', budget, {})
    assert.equal(omittedCount(text), 1)
    assert.match(text, /the other 1 was omitted by the `maxInlineBytes` budget, and `catalog\.search` finds it\./)
    assert.doesNotMatch(text, /were omitted/)
  })

  it('scopes the exclusion sentence to the tools that are actually unreachable', () => {
    const open = renderSections(ENTRIES, 'hybrid', 24_000, {})
    assert.doesNotMatch(open, /reachable neither directly nor from inside a program/)
    const scoped = renderSections(ENTRIES, 'hybrid', 24_000, {}, ['danger'])
    assert.match(scoped, /`danger` is excluded from programs: such a tool stays bound to the agent, but it is reachable neither directly nor from inside a program\./)
  })

  it('keeps a directly callable tool out of the exclusion sentence', () => {
    const text = renderSections(ENTRIES, 'hybrid', 24_000, {}, ['danger'])
    assert.match(text, /### Directly callable[\s\S]*gamma\(\)/)
    assert.match(text, /Every tool this program can call is listed below/)
    assert.doesNotMatch(text, /`gamma` is excluded/)
  })

  it('makes no listing claim when nothing is bound', () => {
    const text = renderSections([], 'hybrid', 24_000, {})
    assert.doesNotMatch(text, /listed below/)
    assert.match(text, /This program has no tools bound other than `run_code`\./)
  })

  it('keeps the shipped process wording when the runtime does not retain state', () => {
    const runtimes: readonly ProgramRuntime[] = [{}, { retainsState: false }]
    for (const runtime of runtimes) {
      const text = renderSections(ENTRIES, 'hybrid', 24_000, runtime)
      assert.ok(text.startsWith(RULES), 'the rules are unchanged')
      assert.match(text, /Each program is a fresh Node process with an empty `process\.env`\. A program cannot import modules or reach the filesystem, the network or the process/)
      assert.doesNotMatch(text, /Node APIs are reachable/)
    }
  })

  it('states persisted state instead of a fresh process when the runtime retains it', () => {
    const text = renderSections(ENTRIES, 'hybrid', 24_000, { retainsState: true })
    assert.match(text, /Variables persist between calls for this agent because the runtime keeps one REPL per agent, and the host may reset it\./)
    assert.doesNotMatch(text, /fresh Node process/)
    assert.doesNotMatch(text, /empty `process\.env`/)
  })

  it('defers to the runtime instructions instead of repeating them', () => {
    const executionInstructions = 'Each call resumes the same REPL, so variables persist between calls.'
    const text = renderSections(ENTRIES, 'hybrid', 24_000, { retainsState: true, executionInstructions })
    assert.match(text, /Variables persist between calls for this agent, and the host may reset them\./)
    assert.ok(!text.includes(executionInstructions), 'the instructions stay in the run_code description')
    assert.doesNotMatch(text, /one REPL per agent/)
    assert.doesNotMatch(text, /fresh Node process/)
  })

  it('orders discovery by uncertainty, completeness, search, outputs, then the process', () => {
    const at = (needle: string): number => RULES.indexOf(needle)
    assert.ok(at('listed below') < at('Match tools by capability'))
    assert.ok(at('Match tools by capability') < at('Never conclude that a capability is missing'))
    assert.ok(at('Never conclude that a capability is missing') < at('console.log(...)'))
    assert.ok(at('console.log(...)') < at('fresh Node process'))
  })

  it('scopes call ordering to a single program', () => {
    assert.match(RULES, /Within one program, independent read-only calls may overlap under `Promise\.all` while mutating calls run alone, in submission order; separate programs can overlap, so do not rely on ordering across them\./)
  })

  it('states the bound set can change mid-session', () => {
    assert.match(RULES, /bound set, which can grow or shrink between calls/)
  })
})

describe('callRules', () => {
  it('names the failure code that opens a rejected nested call', () => {
    assert.match(RULES, /`toolName` names the failed tool/)
    assert.match(RULES, /`message` opens with a bracketed code/)
    for (const code of TOOL_FAILURE_CODES) {
      assert.match(RULES, new RegExp(`\`${code}\``), `callRules names ${code}`)
    }
  })

  it('keeps a timeout or a denial apart from a missing tool', () => {
    assert.match(RULES, /a timeout or a denial says nothing about whether the tool exists/)
  })

  it('drops the completeness claim when the total is zero', () => {
    assert.doesNotMatch(callRules({}, facts('hybrid', 0, 0)), /listed below/)
  })
})

describe('directInstruction', () => {
  it('names the bound direct tools without pointing at a section', () => {
    const text = directInstruction(['skill', 'ask_user_question'])
    assert.ok(text.startsWith(ONLY_INSTRUCTION))
    assert.match(text, /Call `skill`, `ask_user_question` directly/)
    assert.doesNotMatch(text, /below/)
  })

  it('states the bare transport rule without direct tools', () => {
    const text = directInstruction([])
    assert.equal(text, '`run_code` is the program transport: a tool call naming any other tool fails. Reach every other tool from inside the program.')
    assert.doesNotMatch(text, /directly callable/)
  })
})

describe('ambient access guidance', () => {
  function rules(bound: readonly string[], allowed: boolean): string {
    return callRules({}, facts('hybrid', ENTRIES.length, 0), { allowed, bound })
  }

  it('states that a program cannot import or reach the host', () => {
    const text = rules(['read', 'write'], false)
    assert.match(text, /A program cannot import modules or reach the filesystem, the network or the process: use the bound tools — `tools\.read`, `tools\.write` — so the call goes through approval and the change is recorded\./)
    assert.doesNotMatch(text, /Node APIs are reachable/)
    assert.doesNotMatch(text, /import\('node:fs'\)/)
  })

  it('names only the write tools that are bound', () => {
    assert.match(rules(['other'], false), /: use the bound tools so the call goes through approval and the change is recorded\./)
    assert.doesNotMatch(rules(['other'], false), /the bound tools —/)
  })

  it('does not claim imports are unavailable when the gate is disabled', () => {
    const text = rules(['write'], true)
    assert.doesNotMatch(text, /cannot import modules/)
    assert.match(text, /Imports, the filesystem, the network and the process are reachable directly because `allowAmbientAccess` is enabled; prefer the bound tools — `tools\.write` — so the call goes through approval and the change is recorded\./)
  })

  it('derives the claim from the flag at render time', () => {
    const denied = renderSections(ENTRIES, 'hybrid', 24_000, {}, [], false)
    const allowed = renderSections(ENTRIES, 'hybrid', 24_000, {}, [], true)
    assert.match(denied, /A program cannot import modules or reach the filesystem, the network or the process/)
    assert.match(allowed, /reachable directly because `allowAmbientAccess` is enabled/)
    assert.doesNotMatch(allowed, /cannot import modules/)
  })

  it('keeps the claim in the persistent-process branch', () => {
    const text = renderSections(ENTRIES, 'hybrid', 24_000, { retainsState: true }, [], false)
    assert.match(text, /Variables persist between calls for this agent because the runtime keeps one REPL per agent, and the host may reset it\. A program cannot import modules or reach the filesystem, the network or the process/)
    assert.doesNotMatch(text, /Node APIs are reachable/)
  })
})
