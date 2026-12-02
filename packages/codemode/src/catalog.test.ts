import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { buildCatalog, describeCatalogEntry, jsonSchemaToTs, renderSchemaBlock, renderSignature, searchCatalog, summarizeDescription } from './catalog.js'

const ECHO = {
  name: 'echo',
  description: 'Echo the text back. Useful for checking the pipe.',
  parameters: { type: 'object', properties: { text: { type: 'string', description: 'Text to echo back.' } }, required: ['text'] },
  output: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
}

const EDIT = {
  name: 'edit',
  description: 'Replace one exact string in a file. Fails when the string is absent.',
  parameters: {
    type: 'object',
    properties: { path: { type: 'string' }, oldText: { type: 'string' }, newText: { type: 'string' } },
    required: ['path', 'oldText', 'newText'],
  },
  output: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
}

const PWSH = { name: 'pwsh', description: 'Run a PowerShell command.', parameters: { type: 'object', properties: {} } }

describe('buildCatalog', () => {
  it('sorts by name and skips excluded and transport names', () => {
    const entries = buildCatalog([PWSH, EDIT, ECHO, { ...ECHO, name: 'run_code' }], { pinned: [], direct: [], exclude: ['pwsh'] })
    assert.deepEqual(entries.map(entry => entry.name), ['echo', 'edit'])
  })

  it('marks pinned and direct entries', () => {
    const entries = buildCatalog([ECHO, EDIT], { pinned: ['edit'], direct: ['echo'], exclude: [] })
    assert.deepEqual(entries.map(entry => [entry.name, entry.pinned, entry.direct]), [
      ['echo', false, true],
      ['edit', true, false],
    ])
  })

  it('summarizes the capability text and keeps the clean signature', () => {
    const [entry] = buildCatalog([EDIT], { pinned: [], direct: [], exclude: [] })
    assert.equal(entry?.summary, 'Replace one exact string in a file. Fails when the string is absent.')
    assert.equal(entry?.signature, 'edit(path: string, oldText: string, newText: string) => { path: string }')
  })

  it('builds a detail block as signature, summary, then arguments', () => {
    const [entry] = buildCatalog([ECHO], { pinned: [], direct: [], exclude: [] })
    assert.equal(
      entry?.detail,
      ['echo(text: string) => { text: string }', 'Echo the text back. Useful for checking the pipe.', '    text: string — Text to echo back.'].join('\n'),
    )
    assert.equal(entry?.schemaBlock, '    text: string — Text to echo back.')
  })

  it('omits the summary line when the description has no capability text', () => {
    const [entry] = buildCatalog([{ name: 'bare', description: '   ', parameters: { type: 'object', properties: {} } }], { pinned: [], direct: [], exclude: [] })
    assert.equal(entry?.summary, '')
    assert.equal(entry?.detail, 'bare() => JsonValue\n  (no arguments)')
  })

  it('renders an index signature with per-argument docs', () => {
    const [entry] = buildCatalog([ECHO], { pinned: [], direct: [], exclude: [] })
    assert.equal(entry?.indexSignature, 'echo(text: string /* Text to echo back. */) => { text: string }')
  })

  it('indexes the parameter names for search', () => {
    const [entry] = buildCatalog([ECHO], { pinned: [], direct: [], exclude: [] })
    assert.equal(entry?.parameterNames, 'text')
  })
})

describe('summarizeDescription', () => {
  it('keeps a later-paragraph use cue and drops unrelated later paragraphs', () => {
    const text = 'Search the web for current information.\n\nReturns sources.\n\nUse this when the answer depends on newer data.'
    assert.equal(summarizeDescription(text), 'Search the web for current information. Use this when the answer depends on newer data.')
  })

  it('keeps every trigger prefix even past the cap', () => {
    for (const cue of ['Use this', 'Use when', 'Use for', 'Prefer', 'Do not use']) {
      const summary = summarizeDescription(`Read a file.\n\n${cue} a tool fits.`)
      assert.equal(summary, `Read a file. ${cue} a tool fits.`, cue)
    }
  })

  it('cuts on a sentence boundary at the cap', () => {
    const sentence = `A${'a'.repeat(99)}.`
    const summary = summarizeDescription([sentence, sentence, sentence].join(' '))
    assert.equal(summary, [sentence, sentence].join(' '))
    assert.ok(summary.length <= 260)
  })

  it('keeps a cue sentence that would overflow the cap', () => {
    const summary = summarizeDescription(`${'a'.repeat(250)}. Use this for pages that need JavaScript.`)
    assert.match(summary, /Use this for pages that need JavaScript\.$/)
    assert.ok(summary.length > 260)
  })

  it('caps a pathological first sentence at four hundred characters', () => {
    const summary = summarizeDescription(`${'d'.repeat(600)}. Later sentence. Use this when desperate.`)
    assert.ok(summary.startsWith(`${'d'.repeat(399)}…`), 'the first sentence ends on the hard cap')
    assert.ok(summary.endsWith('Use this when desperate.'))
    assert.ok(summary.length <= 601, `summary is ${summary.length} characters`)
  })

  it('spends at most two hundred characters on the cue tail', () => {
    const cue = (index: number): string => `Use this for case ${index} ${'c'.repeat(100)}.`
    const summary = summarizeDescription(`Read a file.\n\n${cue(1)} ${cue(2)} ${cue(3)}`)
    assert.ok(summary.startsWith(`Read a file. ${cue(1)}`))
    assert.doesNotMatch(summary, /case 3/)
    assert.ok(summary.length <= 'Read a file.'.length + 1 + 200, `summary is ${summary.length} characters`)
  })

  it('states the empty case', () => {
    assert.equal(summarizeDescription('   '), '')
  })

  it('drops a cue that has no room left instead of leaving a fragment', () => {
    const cue = `Use this for case 1 ${'c'.repeat(169)}.`
    const summary = summarizeDescription(`Read a file.\n\n${cue} Use this when case 2 matters.`)
    assert.ok(summary.startsWith(`Read a file. ${cue}`), summary)
    assert.doesNotMatch(summary, /case 2/)
  })
})

describe('renderSchemaBlock', () => {
  const block = (description: string): string => renderSchemaBlock({ type: 'object', properties: { value: { type: 'string', description } } })

  it('keeps a description that carries e.g. or i.e.', () => {
    assert.equal(block('ast-grep pattern, e.g. `$A == $A`.'), '    value?: string — ast-grep pattern, e.g. `$A == $A`.')
    assert.equal(block('Line numbers, i.e. 1-based counting.'), '    value?: string — Line numbers, i.e. 1-based counting.')
  })

  it('keeps a version number and a URL intact and still splits on a sentence end', () => {
    assert.equal(block('Runs on Node 22.14.0 or newer. Use a recent LTS.'), '    value?: string — Runs on Node 22.14.0 or newer.')
    assert.equal(block('Docs live at https://example.com/docs. Read them first.'), '    value?: string — Docs live at https://example.com/docs.')
  })
})

describe('renderSignature', () => {
  it('renders required parameters without optional markers', () => {
    assert.equal(renderSignature('echo', ECHO.parameters, ECHO.output), 'echo(text: string) => { text: string }')
  })

  it('quotes exotic tool names and marks optional fields', () => {
    assert.equal(renderSignature('my-tool', { type: 'object', properties: { 'dry-run': { type: 'boolean' } } }, undefined), '"my-tool"("dry-run"?: boolean) => JsonValue')
  })

  it('appends one comment per documented parameter when inline docs are on', () => {
    const parameters = {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'File path, absolute or relative to the working directory.' },
        limit: { type: 'number', description: 'Maximum number of lines to return.' },
      },
      required: ['path'],
    }
    assert.equal(
      renderSignature('read', parameters, undefined, { inlineDocs: true }),
      'read(path: string /* File path, absolute or relative to the working… */, limit?: number /* Maximum number of lines to return. */) => JsonValue',
    )
  })

  it('caps an inline doc and keeps a comment from closing early', () => {
    const parameters = {
      type: 'object',
      properties: { query: { type: 'string', description: 'Contains */ early and then keeps going far beyond the forty-eight character cap without a clause' } },
    }
    const signature = renderSignature('search', parameters, undefined, { inlineDocs: true })
    const doc = /\/\* (.*) \*\//.exec(signature)?.[1] ?? ''
    assert.ok(doc.length <= 48)
    assert.ok(doc.endsWith('…'))
    assert.doesNotMatch(doc, /\*\//)
  })
})

describe('jsonSchemaToTs', () => {
  it('renders enums, consts and arrays', () => {
    assert.equal(jsonSchemaToTs({ type: 'string', enum: ['a', 'b'] }), '"a" | "b"')
    assert.equal(jsonSchemaToTs({ const: 3 }), '3')
    assert.equal(jsonSchemaToTs({ type: 'array', items: { type: 'string' } }), 'string[]')
    assert.equal(jsonSchemaToTs({ type: 'array', items: { oneOf: [{ type: 'string' }, { type: 'number' }] } }), '(string | number)[]')
  })

  it('falls back to JsonValue for unconstrained nodes', () => {
    assert.equal(jsonSchemaToTs({ type: 'json' }), 'JsonValue')
    assert.equal(jsonSchemaToTs(undefined), 'JsonValue')
  })

  it('renders object nodes with an index signature when open', () => {
    assert.equal(jsonSchemaToTs({ type: 'object', properties: { a: { type: 'boolean' } }, additionalProperties: true, required: ['a'] }), '{ a: boolean; [key: string]: JsonValue }')
  })
})

describe('searchCatalog', () => {
  const entries = buildCatalog([ECHO, EDIT, PWSH], { pinned: [], direct: [], exclude: [] })

  it('ranks an exact name match first and drops non-matches', () => {
    assert.deepEqual(
      searchCatalog(entries, 'edit', 3).map(hit => hit.name),
      ['edit'],
    )
  })

  it('matches on description tokens', () => {
    assert.deepEqual(
      searchCatalog(entries, 'powershell', 3).map(hit => hit.name),
      ['pwsh'],
    )
  })

  it('matches a trigger sentence from a later paragraph', () => {
    const browser = {
      name: 'browser',
      description: 'Drive a real Chrome window.\n\nUse this for pages that need JavaScript.',
      parameters: { type: 'object', properties: {} },
    }
    const catalog = buildCatalog([browser], { pinned: [], direct: [], exclude: [] })
    assert.deepEqual(
      searchCatalog(catalog, 'javascript', 3).map(hit => hit.name),
      ['browser'],
    )
  })

  it('returns an empty list when nothing matches', () => {
    assert.deepEqual(searchCatalog(entries, 'kubernetes', 3), [])
  })

  it('matches a name only at a token boundary', () => {
    const catalog = buildCatalog([{ name: 'plugin_manager', description: 'Zzz.', parameters: { type: 'object', properties: {} } }], { pinned: [], direct: [], exclude: [] })
    assert.deepEqual(searchCatalog(catalog, 'in a', 5), [])
    assert.deepEqual(
      searchCatalog(catalog, 'plug', 5).map(hit => hit.name),
      ['plugin_manager'],
    )
  })

  it('does not return an unrelated tool just because it is direct or pinned', () => {
    const catalog = buildCatalog([ECHO, EDIT], { pinned: ['echo'], direct: ['edit'], exclude: [] })
    assert.deepEqual(searchCatalog(catalog, 'kubernetes', 3), [])
  })

  it('bounds the result count', () => {
    assert.equal(searchCatalog(entries, '', 2).length, 2)
  })
})

describe('searchCatalog over harness-shaped tools', () => {
  const TOOLS = [
    {
      name: 'read',
      description: 'Read a file from disk, with line numbers.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'File to read.' },
          offset: { type: 'number', description: 'First line of a windowed read, 0-based.' },
          limit: { type: 'number', description: 'Maximum number of lines to return.' },
          pdf: { type: 'boolean', description: 'Extract the text of a PDF instead of reading lines.' },
        },
        required: ['path'],
      },
    },
    {
      name: 'grep',
      description: 'Search file contents for a regular expression.',
      parameters: { type: 'object', properties: { pattern: { type: 'string', description: 'Regular expression to find.' } }, required: ['pattern'] },
    },
    {
      name: 'edit',
      description: 'Replace one exact string in a file.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'File to change.' },
          oldText: { type: 'string', description: 'Text that must appear exactly once.' },
          newText: { type: 'string', description: 'Replacement text written in its place.' },
        },
        required: ['path', 'oldText', 'newText'],
      },
    },
    {
      name: 'pwsh',
      description: 'Run a PowerShell command in a persistent session.',
      parameters: { type: 'object', properties: { command: { type: 'string', description: 'The shell command line to run.' } }, required: ['command'] },
    },
    {
      name: 'schedule_create',
      description: 'Create a recurring scheduled session.',
      parameters: {
        type: 'object',
        properties: {
          rrule: { type: 'string', description: 'iCalendar RRULE such as FREQ=WEEKLY;BYDAY=MO;INTERVAL=2. A cron expression is rejected.' },
          prompt: { type: 'string', description: 'Instruction delivered at each occurrence.' },
        },
        required: ['rrule', 'prompt'],
      },
    },
    {
      name: 'web_search',
      description: 'Search the web for current information.',
      parameters: { type: 'object', properties: { query: { type: 'string', description: 'What to look for.' } } },
    },
    {
      name: 'plugin_manager',
      description: 'Manage installed plugins: list, install, enable and disable them.',
      parameters: { type: 'object', properties: { name: { type: 'string', description: 'Plugin name.' } } },
    },
    {
      name: 'ask_wiki_question',
      description: 'Ask a question about a GitHub repository.',
      parameters: {
        type: 'object',
        properties: {
          repoName: { type: 'string', description: 'Repository in owner/repo form.' },
          question: { type: 'string', description: 'The question to ask.' },
        },
        required: ['repoName', 'question'],
      },
    },
  ]
  const entries = buildCatalog(TOOLS, { pinned: [], direct: [], exclude: [] })
  const top = (query: string): string[] => searchCatalog(entries, query, 3).map(hit => hit.name)
  const ranked = (query: string): string[] => searchCatalog(entries, query, entries.length).map(hit => hit.name)

  it('finds the tool whose capability lives in its argument docs', () => {
    const cases: readonly (readonly [string, string])[] = [
      ['replace text in a file', 'edit'],
      ['run a shell command', 'pwsh'],
      ['read a PDF', 'read'],
      ['cron', 'schedule_create'],
      ['windowed', 'read'],
    ]
    for (const [query, expected] of cases) {
      const names = top(query)
      assert.ok(names.includes(expected), `"${query}" returned ${JSON.stringify(names)}`)
    }
  })

  it('ranks a name match above an argument-doc match', () => {
    assert.equal(top('read')[0], 'read')
    assert.equal(top('schedule_create')[0], 'schedule_create')
  })

  it('puts a capability match above a name that only matches stopword fragments', () => {
    const names = ranked('replace text in a file')
    assert.equal(names[0], 'edit', `ranked ${JSON.stringify(names)}`)
    assert.ok(names.indexOf('read') < names.indexOf('plugin_manager'), `ranked ${JSON.stringify(names)}`)
  })

  it('does not score a fragment that only appears inside a longer identifier', () => {
    const catalog = buildCatalog([{ name: 'plugin_manager', description: 'Zzz.', parameters: { type: 'object', properties: {} } }], { pinned: [], direct: [], exclude: [] })
    assert.deepEqual(searchCatalog(catalog, 'in a', 5), [])
  })

  it('finds a tool by a parameter name, not only by its argument docs', () => {
    assert.equal(ranked('offset')[0], 'read', `ranked ${JSON.stringify(ranked('offset'))}`)
    assert.equal(ranked('repoName')[0], 'ask_wiki_question', `ranked ${JSON.stringify(ranked('repoName'))}`)
  })
})

describe('describeCatalogEntry', () => {
  it('expands one entry with its argument block', () => {
    const entries = buildCatalog([ECHO], { pinned: [], direct: [], exclude: [] })
    const detail = describeCatalogEntry(entries, 'echo')
    assert.match(detail ?? '', /^echo\(text: string\) => \{ text: string \}\n/)
    assert.match(detail ?? '', /^ {4}text: string — Text to echo back\.$/m)
  })

  it('returns undefined for an unknown name', () => {
    assert.equal(describeCatalogEntry([], 'nope'), undefined)
  })
})
