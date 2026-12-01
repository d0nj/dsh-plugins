import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { diffTotals, hunkRows, metaHunks, runningHunks, shortenPath } from './diff-model.js'

describe('hunkRows', () => {
  it('numbers a new file as pure additions', () => {
    const rows = hunkRows({ path: 'a.ts', before: null, after: 'one\ntwo' })
    assert.deepEqual(rows.map((row) => [row.kind, row.text, row.oldLine, row.newLine]), [
      ['add', 'one', undefined, 1],
      ['add', 'two', undefined, 2],
    ])
  })

  it('pairs context lines around one changed line', () => {
    const rows = hunkRows({ path: 'a.ts', before: 'a\nb\nc', after: 'a\nB\nc' })
    assert.deepEqual(rows.map((row) => [row.kind, row.text, row.oldLine, row.newLine]), [
      ['context', 'a', 1, 1],
      ['delete', 'b', 2, undefined],
      ['add', 'B', undefined, 2],
      ['context', 'c', 3, 3],
    ])
  })

  it('reports deletions before insertions for a replaced block', () => {
    const rows = hunkRows({ path: 'a.ts', before: 'x\ny', after: 'z' })
    assert.deepEqual(rows.map((row) => row.kind), ['delete', 'delete', 'add'])
  })

  it('ignores a trailing newline instead of inventing an empty row', () => {
    assert.equal(hunkRows({ path: 'a.ts', before: null, after: 'one\n' }).length, 1)
  })

  it('treats identical text as pure context', () => {
    assert.deepEqual(hunkRows({ path: 'a.ts', before: 'same', after: 'same' }).map((row) => row.kind), ['context'])
  })

  it('normalises windows line endings', () => {
    assert.deepEqual(hunkRows({ path: 'a.ts', before: 'a\r\nb', after: 'a\r\nc' }).map((row) => row.text), ['a', 'b', 'c'])
  })
})

describe('diffTotals', () => {
  it('counts added and removed rows', () => {
    const rows = hunkRows({ path: 'a.ts', before: 'a\nb\nc', after: 'a\nB\nc' })
    assert.deepEqual(diffTotals(rows), { added: 1, removed: 1 })
  })

  it('reports zero for context only', () => {
    assert.deepEqual(diffTotals(hunkRows({ path: 'a.ts', before: 'x', after: 'x' })), { added: 0, removed: 0 })
  })
})

describe('metaHunks', () => {
  it('reads the settled write/edit payload', () => {
    const hunks = metaHunks({
      operation: 'update',
      path: 'src/a.ts',
      diffs: [{ path: 'src/a.ts', before: 'a', after: 'b', operation: 'update' }],
    })
    assert.deepEqual(hunks, [{ path: 'src/a.ts', before: 'a', after: 'b', operation: 'update' }])
  })

  it('accepts a created file whose before text is null', () => {
    assert.deepEqual(metaHunks({ diffs: [{ path: 'new.ts', before: null, after: 'x' }] }), [
      { path: 'new.ts', before: null, after: 'x' },
    ])
  })

  it('drops entries that cannot render a diff', () => {
    assert.deepEqual(metaHunks({
      diffs: [
        { path: '', before: null, after: 'x' },
        { path: 'a.ts', after: 'x' },
        { path: 'b.ts', before: 1, after: 'x' },
        'not an object',
      ],
    }), [])
  })

  it('is empty for a missing or non-object meta', () => {
    assert.deepEqual(metaHunks(undefined), [])
    assert.deepEqual(metaHunks({ stopped: true }), [])
  })
})

describe('runningHunks', () => {
  it('previews a write from its arguments', () => {
    assert.deepEqual(runningHunks('write', { file_path: 'a.ts', content: 'x' }), [
      { path: 'a.ts', before: null, after: 'x', operation: 'create' },
    ])
  })

  it('previews an edit from its arguments', () => {
    assert.deepEqual(runningHunks('edit', { file_path: 'a.ts', old_string: 'a', new_string: 'b' }), [
      { path: 'a.ts', before: 'a', after: 'b' },
    ])
  })

  it('has no preview for apply_patch or incomplete arguments', () => {
    assert.deepEqual(runningHunks('apply_patch', { input: '*** Begin Patch' }), [])
    assert.deepEqual(runningHunks('write', { content: 'x' }), [])
    assert.deepEqual(runningHunks('edit', { file_path: 'a.ts' }), [])
  })
})

describe('shortenPath', () => {
  it('strips the working directory prefix', () => {
    assert.equal(shortenPath('D:\\repo\\src\\a.ts', 'D:\\repo', 'D:\\'), 'src/a.ts')
  })

  it('strips the home prefix when the path is not under the working directory', () => {
    assert.equal(shortenPath('/home/me/.dsh/x.yml', '/srv/app', '/home/me'), '.dsh/x.yml')
  })

  it('keeps a path that is outside both roots', () => {
    assert.equal(shortenPath('E:\\other\\a.ts', 'D:\\repo', 'D:\\'), 'E:\\other\\a.ts')
  })
})
