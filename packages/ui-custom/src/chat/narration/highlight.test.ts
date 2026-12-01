import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { FRESH_STATE, highlightLine, lexLine } from './highlight.js'
import type { LexState } from './highlight.js'
import type { CodeSpan } from './highlight.js'

function tones(spans: CodeSpan[]): string[] {
  return spans.map((span) => span.tone + ':' + span.text)
}

function reassembles(source: string): void {
  assert.equal(highlightLine(source).map((span) => span.text).join(''), source)
}

describe('highlightLine', () => {
  it('reassembles any line exactly', () => {
    for (const line of ['', 'const a = 1', '  // note', 'x = "a\\"b"', 'if (a && b) { return c }']) {
      reassembles(line)
    }
  })

  it('marks keywords and leaves other identifiers plain', () => {
    assert.deepEqual(tones(highlightLine('const value = total')), [
      'keyword:const',
      'plain: value = total',
    ])
  })

  it('keeps an escaped quote inside one string span', () => {
    assert.deepEqual(tones(highlightLine('x = "a\\"b"')), ['plain:x = ', 'string:"a\\"b"'])
  })

  it('runs a line comment to the end of the line', () => {
    assert.deepEqual(tones(highlightLine('a = 1 // why')), [
      'plain:a = ',
      'number:1',
      'plain: ',
      'comment:// why',
    ])
  })

  it('treats a bare hash as a comment only after whitespace', () => {
    assert.deepEqual(tones(highlightLine('# note')), ['comment:# note'])
    assert.deepEqual(tones(highlightLine('let x = y#tag')), ['keyword:let', 'plain: x = y#tag'])
  })

  it('closes a block comment on the same line and holds an unterminated one', () => {
    assert.deepEqual(tones(highlightLine('/* a */ b')), ['comment:/* a */', 'plain: b'])
    assert.deepEqual(tones(highlightLine('a /* open')), ['plain:a ', 'comment:/* open'])
  })

  it('recognises decimal and prefixed numbers', () => {
    assert.deepEqual(tones(highlightLine('0xFF 12 3.5e-2')), [
      'number:0xFF',
      'plain: ',
      'number:12',
      'plain: ',
      'number:3.5e-2',
    ])
  })

  it('does not treat a keyword embedded in a longer identifier as one', () => {
    assert.deepEqual(tones(highlightLine('constant returns')), ['plain:constant returns'])
  })
})

function tonesOf(text: string, state: LexState, language: Parameters<typeof lexLine>[2]): string[] {
  return tones([...lexLine(text, state, language).spans])
}

describe('lexLine', () => {
  it('carries an open block comment into the following lines', () => {
    const first = lexLine('a /* open', FRESH_STATE, 'c')
    assert.equal(first.state.block, '*/')
    const second = lexLine('still inside', first.state, 'c')
    assert.deepEqual(second.spans.map((span) => span.tone), ['comment'])
    assert.equal(second.state.block, '*/')
    const third = lexLine('done */ tail', second.state, 'c')
    assert.deepEqual(tones([...third.spans]), ['comment:done */', 'plain: tail'])
    assert.equal(third.state.block, null)
  })

  it('carries a template literal across lines', () => {
    const first = lexLine('const a = `one', FRESH_STATE, 'ts')
    assert.equal(first.state.multiline, '`')
    assert.deepEqual(tonesOf('two` + b', first.state, 'ts'), ['string:two`', 'plain: + b'])
  })


  it('reads a hash as a comment in python but as text in typescript', () => {
    assert.deepEqual(tonesOf('# note', FRESH_STATE, 'python'), ['comment:# note'])
    assert.deepEqual(tonesOf('let x = 1 # trailing', FRESH_STATE, 'ts'), [
      'keyword:let',
      'plain: x = ',
      'number:1',
      'plain: # trailing',
    ])
  })

  it('never reads a json slash pair as a comment', () => {
    assert.deepEqual(tonesOf('a // b', FRESH_STATE, 'json'), ['plain:a // b'])
  })

  it('marks a callable name but not a keyword followed by a parenthesis', () => {
    assert.deepEqual(tonesOf('run(1)', FRESH_STATE, 'ts'), ['call:run', 'plain:(', 'number:1', 'plain:)'])
    assert.deepEqual(tonesOf('if (a)', FRESH_STATE, 'ts'), ['keyword:if', 'plain: (a)'])
  })

  it('matches sql keywords regardless of case', () => {
    assert.deepEqual(tonesOf('Select a from t', FRESH_STATE, 'sql'), [
      'keyword:Select',
      'plain: a ',
      'keyword:from',
      'plain: t',
    ])
  })
})