import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { StrippedText, splitWords, stripCodeBlocks } from './reasoning.js'

describe('splitWords', () => {
  it('keeps whitespace as its own token so the text reassembles exactly', () => {
    const source = 'one two\n  three'
    assert.equal(splitWords(source).join(''), source)
    assert.deepEqual(splitWords(source), ['one', ' ', 'two', '\n  ', 'three'])
  })

  it('returns nothing for empty text', () => {
    assert.deepEqual(splitWords(''), [])
  })
})

describe('stripCodeBlocks', () => {
  it('removes a fenced block and keeps the prose around it', () => {
    const source = 'I will change this.\n```ts\nconst a = 1\n```\nThen it works.'
    assert.equal(stripCodeBlocks(source), 'I will change this.\nThen it works.\n\u2026')
  })

  it('removes every fenced block, not only the first', () => {
    const source = 'one\n```\na\n```\ntwo\n```js\nb\n```\nthree'
    assert.equal(stripCodeBlocks(source), 'one\ntwo\nthree\n\u2026')
  })

  it('drops an unterminated block to the end of the stream', () => {
    assert.equal(stripCodeBlocks('thinking\n```ts\nconst a = 1'), 'thinking\n\u2026')
  })

  it('supports tilde fences', () => {
    assert.equal(stripCodeBlocks('a\n~~~\ncode\n~~~\nb'), 'a\nb\n\u2026')
  })

  it('keeps inline code spans', () => {
    assert.equal(stripCodeBlocks('use `requestAnimationFrame` here'), 'use `requestAnimationFrame` here')
  })

  it('lets a longer fence close a shorter one', () => {
    const source = '```\nouter\n````\nprose\n```\nafter'
    assert.equal(stripCodeBlocks(source), 'prose\n\u2026')
  })

  it('keeps a fence that is indented too far to be a block', () => {
    const source = '    ```\n    indented '
    assert.equal(stripCodeBlocks(source), source)
  })

  it('collapses the blank gap a removed block leaves', () => {
    assert.equal(stripCodeBlocks('a\n\n```\ncode\n```\n\nb'), 'a\n\nb\n\u2026')
  })

  it('returns an empty string when the reasoning is only code', () => {
    assert.equal(stripCodeBlocks('```\ncode\n```'), '')
  })
})

describe('StrippedText', () => {
  const samples = [
    'I will change this.\n```ts\nconst a = 1\n```\nThen it works.',
    'one\n```\na\n```\ntwo\n```js\nb\n```\nthree',
    'thinking\n```ts\nconst a = 1',
    'a\n\n\n\nb',
    '\n\nleading blanks\nthen prose\n\n',
    'a\n```\nouter\n````\nprose\n```\nafter',
    'use `requestAnimationFrame` here',
    '',
  ]

  it('reaches the whole-string result from any chunk split', () => {
    for (const sample of samples) {
      const expected = stripCodeBlocks(sample)
      for (let at = 0; at <= sample.length; at += 1) {
        const stripped = new StrippedText()
        stripped.push(sample.slice(0, at))
        stripped.push(sample.slice(at))
        assert.equal(stripped.text, expected, 'split at ' + String(at) + ': ' + sample)
      }
    }
  })

  it('grows the same text one character at a time', () => {
    const sample = 'prose\n```\ncode\n```\nmore'
    const stripped = new StrippedText()
    let built = ''
    for (const character of sample) {
      built += character
      stripped.push(character)
      assert.equal(stripped.text, stripCodeBlocks(built))
    }
  })

  it('returns to the last mark after a rewrite', () => {
    const stripped = new StrippedText()
    stripped.push('kept\n')
    stripped.mark()
    stripped.push('```\ndropped')
    assert.notEqual(stripped.text, 'kept')
    stripped.rewind()
    assert.equal(stripped.text, 'kept')
    stripped.push('still kept')
    assert.equal(stripped.text, 'kept\nstill kept')
  })
})
