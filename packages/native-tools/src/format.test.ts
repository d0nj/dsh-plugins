import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { capMeta, formatGlob, formatGrep, groupMatches, grepHeader, matchesMeta, pathsMeta } from './format.js'

const hit = (path: string, lineNumber: number, line: string) => ({ path, lineNumber, line })

describe('grep rendering', () => {
  it('reports a single match with a singular noun', () => {
    assert.equal(grepHeader(1, 1), 'Found 1 match')
  })

  it('reports the retained count against the seen count when truncating', () => {
    assert.equal(grepHeader(250, 1240), 'Found 250 of 1240 matches')
  })

  it('renders no matches without a header', () => {
    assert.equal(formatGrep([], 0, 'recovery'), 'No matches found')
  })

  it('groups matches by file in first-seen order with line labels', () => {
    const text = formatGrep([hit('b.ts', 4, 'beta'), hit('a.ts', 1, 'alpha'), hit('b.ts', 9, 'gamma')], 3, 'recovery')
    assert.equal(text, 'Found 3 matches\n\nb.ts\nLine 4: beta\nLine 9: gamma\n\na.ts\nLine 1: alpha')
  })

  it('appends the recovery note only when matches were dropped', () => {
    const complete = formatGrep([hit('a.ts', 1, 'alpha')], 1, 'recovery')
    const dropped = formatGrep([hit('a.ts', 1, 'alpha')], 2, 'recovery')
    assert.equal(complete.includes('recovery'), false)
    assert.equal(dropped.endsWith('(recovery)'), true)
  })
})

describe('glob rendering', () => {
  it('reports no files without a header', () => {
    assert.equal(formatGlob([], 0, 'recovery'), 'No files found')
  })

  it('joins the full list when nothing was dropped', () => {
    assert.equal(formatGlob(['a.ts', 'b.ts'], 2, 'recovery'), 'a.ts\nb.ts')
  })

  it('states the retained and seen counts when dropping paths', () => {
    assert.equal(formatGlob(['a.ts', 'b.ts'], 9, 'recovery'), 'a.ts\nb.ts\n\n(Showing 2 of 9 paths. recovery)')
  })
})

describe('presentation meta', () => {
  it('marks meta truncated only when items were dropped', () => {
    assert.equal(matchesMeta([hit('a.ts', 1, 'a')], 1).truncated, false)
    assert.equal(matchesMeta([hit('a.ts', 1, 'a')], 2).truncated, true)
    assert.equal(pathsMeta(['a.ts'], 1).truncated, false)
  })

  it('keeps total as the pre-cap count while dropping trailing items', () => {
    const meta = pathsMeta(Array.from({ length: 200 }, (_unused, index) => `packages/file-${index}.ts`), 200)
    const capped = capMeta(meta, 512)
    assert.equal(capped.total, 200)
    assert.equal(capped.truncated, true)
    assert.ok(capped.paths.length >= 1)
    assert.ok(capped.paths.length < 200)
    assert.ok(Buffer.byteLength(JSON.stringify(capped)) <= 512 || capped.paths.length === 1)
  })

  it('groups match meta by file', () => {
    const meta = matchesMeta([hit('a.ts', 1, 'x'), hit('a.ts', 2, 'y'), hit('b.ts', 3, 'z')], 3)
    assert.deepEqual(meta.files.map((file) => file.path), ['a.ts', 'b.ts'])
    assert.equal(meta.files[0]?.matches.length, 2)
  })
})

describe('groupMatches', () => {
  it('preserves first-seen file order and per-file line order', () => {
    const groups = groupMatches([hit('z.ts', 5, 'a'), hit('a.ts', 1, 'b'), hit('z.ts', 2, 'c')])
    assert.deepEqual(groups.map((group) => group.path), ['z.ts', 'a.ts'])
    assert.deepEqual(groups[0]?.matches.map((match) => match.lineNumber), [5, 2])
  })
})
