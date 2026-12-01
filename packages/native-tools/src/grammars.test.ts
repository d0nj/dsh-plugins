import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'

import { ensureGrammar, grammarEntry, grammarIdForPath, loadManifest } from './grammars.js'
import { candidatePaths, loadNative } from './native.js'

const addonAvailable = candidatePaths().some((candidate) => existsSync(candidate))
const nativeTest = addonAvailable ? it : it.skip

describe('grammar manifest', () => {
  it('pins a hash and a size for every published grammar', () => {
    const manifest = loadManifest()
    assert.equal(manifest.release, 'v1')
    assert.ok(manifest.grammars.length > 10)
    for (const entry of manifest.grammars) {
      assert.match(entry.sha256, /^[0-9a-f]{64}$/, `${entry.language} sha256`)
      assert.ok(entry.size > 0, `${entry.language} size`)
      assert.match(entry.file, /^[a-z0-9-]+-[0-9a-f]{16}\.wasm$/, `${entry.language} file`)
    }
  })

  it('resolves a language by id and refuses one that is not published', () => {
    const lua = grammarEntry('lua')
    assert.equal(lua?.sha256, '83446c583739247d74ae0953a1844b642fc126a5e773b797ecd0f7b5af686c84')
    assert.equal(lua?.size, 53205)
    assert.equal(grammarEntry('cobol'), undefined)
  })

  it('maps extensions to wasm grammar ids only for languages that are not linked', () => {
    assert.equal(grammarIdForPath('src/main.lua'), 'lua')
    assert.equal(grammarIdForPath('lib/task.rb'), 'ruby')
    assert.equal(grammarIdForPath('schema.sql'), 'sql')
    assert.equal(grammarIdForPath('src/index.ts'), undefined)
    assert.equal(grammarIdForPath('src/main.rs'), undefined)
    assert.equal(grammarIdForPath('no-extension'), undefined)
  })
})

describe('grammar downloads', () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-grammars-'))
  after(() => {
    rmSync(root, { recursive: true, force: true })
  })

  nativeTest('refuses a payload that is not a grammar', async () => {
    const native = loadNative()
    native.setGrammarDir(root)
    const result = await ensureGrammar('lua', {
      fetchImpl: async () => new Response(new Uint8Array([1, 2, 3, 4]), { status: 200 }),
    })
    assert.equal(result.installed, false)
    assert.match(result.reason ?? '', /not a zstd frame|pinned/)
  })

  nativeTest('reports a published-grammar miss before any network call', async () => {
    let called = false
    const result = await ensureGrammar('cobol', {
      fetchImpl: async () => {
        called = true
        return new Response('', { status: 200 })
      },
    })
    assert.equal(result.installed, false)
    assert.match(result.reason ?? '', /no WebAssembly grammar is published/)
    assert.equal(called, false)
  })

  nativeTest('surfaces an HTTP failure as an install failure', async () => {
    const result = await ensureGrammar('lua', {
      fetchImpl: async () => new Response('', { status: 404 }),
    })
    assert.equal(result.installed, false)
    assert.match(result.reason ?? '', /returned 404/)
  })
})
