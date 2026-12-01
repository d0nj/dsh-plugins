import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { INITIAL_STATE, languageForPath, tokenize, tokenizeLine } from './highlight.js'

function plainText(language: Parameters<typeof tokenizeLine>[0], line: string): string {
  return tokenizeLine(language, line).tokens.map((token) => token.text).join('')
}

describe('languageForPath', () => {
  it('maps the extensions a code edit commonly touches', () => {
    assert.equal(languageForPath('src/index.ts'), 'typescript')
    assert.equal(languageForPath('package.json'), 'json')
    assert.equal(languageForPath('src/theme.css'), 'css')
    assert.equal(languageForPath('README.md'), 'markdown')
    assert.equal(languageForPath('scripts/run.sh'), 'shell')
    assert.equal(languageForPath('crates/lib.rs'), 'rust')
    assert.equal(languageForPath('deploy.yaml'), 'yaml')
  })

  it('is case insensitive and ignores directories with dots', () => {
    assert.equal(languageForPath('D:\\repo.v2\\Packages\\Thing.TSX'), 'typescript')
  })

  it('falls back to plain for an unknown or missing extension', () => {
    assert.equal(languageForPath('LICENSE'), 'plain')
    assert.equal(languageForPath('data.unknownext'), 'plain')
  })

  it('recognises script-style filenames without an extension', () => {
    assert.equal(languageForPath('Dockerfile'), 'shell')
  })
})

describe('tokenizeLine', () => {
  it('keeps every character so a line reassembles unchanged', () => {
    const samples: readonly (readonly [Parameters<typeof tokenizeLine>[0], string])[] = [
      ['typescript', 'const answer = compute(42) // done'],
      ['typescript', 'const path = "a\\"b" + `x`'],
      ['json', '{"name": "value", "count": 3}'],
      ['css', '.row { color: #fff; margin: 0 /* reset */ }'],
      ['html', '<div class="card" data-id=7>text</div>'],
      ['shell', 'if [ -f "$file" ]; then echo "yes"; fi'],
      ['python', 'def greet(name): return f"hi {name}"'],
      ['yaml', 'key: value # note'],
      ['markdown', '## Heading with `code` and [link](https://example.com)'],
    ]
    for (const [language, line] of samples) {
      assert.equal(plainText(language, line), line, language)
    }
  })

  it('classifies keywords, functions, numbers and comments', () => {
    const { tokens } = tokenizeLine('typescript', 'const answer = compute(42) // done')
    const kinds = tokens.map((token) => token.kind)
    assert.ok(kinds.includes('keyword'), 'const is a keyword')
    assert.ok(kinds.includes('function'), 'a name before a paren is a call')
    assert.ok(kinds.includes('number'), '42 is a number')
    assert.ok(kinds.includes('comment'), '// done is a comment')
  })

  it('carries an open block comment until the closing marker', () => {
    const first = tokenizeLine('clike', '/* start')
    assert.equal(first.state.blockCommentEnd, '*/')
    const second = tokenizeLine('clike', 'still inside', first.state)
    assert.deepEqual(second.tokens, [{ kind: 'comment', text: 'still inside' }])
    assert.equal(second.state.blockCommentEnd, '*/')
    const third = tokenizeLine('clike', 'end */ const x = 1', second.state)
    assert.equal(third.state.blockCommentEnd, undefined)
    assert.ok(third.tokens.some((token) => token.kind === 'keyword' && token.text === 'const'))
  })

  it('respects escaped quotes inside a string', () => {
    const { tokens } = tokenizeLine('typescript', 'const path = "a\\"b" + tail')
    const string = tokens.find((token) => token.kind === 'string')
    assert.equal(string?.text, '"a\\"b"')
  })

  it('separates markup tags from their attributes', () => {
    const { tokens } = tokenizeLine('html', '<div class="card">x</div>')
    assert.ok(tokens.some((token) => token.kind === 'tag' && token.text === 'div'))
    assert.ok(tokens.some((token) => token.kind === 'attribute' && token.text === 'class'))
    assert.ok(tokens.some((token) => token.kind === 'string' && token.text === '"card"'))
  })

  it('treats a markdown heading as one token', () => {
    const { tokens } = tokenizeLine('markdown', '## Release notes')
    assert.deepEqual(tokens, [{ kind: 'heading', text: '## Release notes' }])
  })

  it('keeps a fenced block open across lines', () => {
    const open = tokenizeLine('markdown', '```ts')
    assert.equal(open.state.blockCommentEnd, 'fence')
    const body = tokenizeLine('markdown', 'const x = 1', open.state)
    assert.equal(body.tokens[0]?.kind, 'string')
    const close = tokenizeLine('markdown', '```', body.state)
    assert.equal(close.state.blockCommentEnd, undefined)
  })

  it('marks shell variables', () => {
    const { tokens } = tokenizeLine('shell', 'echo $HOME')
    assert.ok(tokens.some((token) => token.kind === 'variable' && token.text === '$HOME'))
  })

  it('treats yaml keys as properties and scalars as literals', () => {
    const { tokens } = tokenizeLine('yaml', 'retries: 3')
    assert.ok(tokens.some((token) => token.kind === 'property' && token.text === 'retries'))
    assert.ok(tokens.some((token) => token.kind === 'literal' && token.text === '3'))
  })

  it('renders an unknown language as one plain token', () => {
    assert.deepEqual(tokenizeLine('plain', 'anything at all', INITIAL_STATE).tokens, [
      { kind: 'plain', text: 'anything at all' },
    ])
  })
})

describe('tokenize', () => {
  it('returns one token list per line and handles an empty line', () => {
    const lines = tokenize('python', 'x = 1\n\ny = 2')
    assert.equal(lines.length, 3)
    assert.deepEqual(lines[1], [])
    assert.equal(lines[2]?.map((token) => token.text).join(''), 'y = 2')
  })

  it('reassembles the whole text', () => {
    const text = 'a = 1\n// note\nb = 2'
    const rebuilt = tokenize('typescript', text).map((tokens) => tokens.map((token) => token.text).join('')).join('\n')
    assert.equal(rebuilt, text)
  })
})
