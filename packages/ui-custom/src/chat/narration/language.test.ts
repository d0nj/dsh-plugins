import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { languageOfPath, specOf } from './language.js'

describe('languageOfPath', () => {
  it('reads the extension of a posix and a windows path', () => {
    assert.equal(languageOfPath('src/a.ts'), 'ts')
    assert.equal(languageOfPath('src\\a.py'), 'python')
  })

  it('ignores a dot in a directory and a missing extension', () => {
    assert.equal(languageOfPath('a.b/README'), 'unknown')
    assert.equal(languageOfPath('Makefile'), 'unknown')
  })

  it('is case insensitive about the extension', () => {
    assert.equal(languageOfPath('A.RS'), 'rust')
  })

  it('maps the common aliases', () => {
    assert.equal(languageOfPath('x.tsx'), 'ts')
    assert.equal(languageOfPath('x.jsx'), 'js')
    assert.equal(languageOfPath('x.bash'), 'shell')
    assert.equal(languageOfPath('x.yml'), 'yaml')
  })
})

describe('specOf', () => {
  it('gives typescript the javascript keywords plus its own', () => {
    assert.ok(specOf('ts').keywords.has('const'))
    assert.ok(specOf('ts').keywords.has('interface'))
    assert.ok(!specOf('js').keywords.has('interface'))
  })

  it('gives a commentless language no line comments', () => {
    assert.deepEqual([...specOf('json').lineComments], [])
  })
})