import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'

import { candidatePaths, loadNative } from './native.js'
import { resolveConfig } from './index.js'
import { validateInclude } from './tools/grep.js'

const addonAvailable = candidatePaths().some((candidate) => existsSync(candidate))
const nativeTest = addonAvailable ? it : it.skip

describe('config', () => {
  it('defaults every limit and switch', () => {
    const resolved = resolveConfig({})
    assert.deepEqual(resolved, {
      grep: true,
      glob: true,
      read: true,
      edit: true,
      write: false,
      astGrep: true,
      astEdit: true,
      grepMaxMatches: 250,
      grepMaxLineBytes: 2000,
      globMaxResults: 100,
      readLimit: 2000,
      readMaxLineLength: 2000,
      readMaxBytes: 51200,
      readSummaryMinLines: 200,
      readSummaryMinBodyLines: 6,
      grammarDir: undefined,
      grammarBaseUrl: 'https://github.com/stencil-hq/wasm-grammars/releases/download/v1',
      grammarAutoDownload: true,
      timeoutMs: 30_000,
    })
  })

  it('rejects a non-positive or fractional limit', () => {
    assert.equal(resolveConfig({ grepMaxMatches: 0 }), undefined)
    assert.equal(resolveConfig({ globMaxResults: 1.5 }), undefined)
    assert.equal(resolveConfig({ timeoutMs: -1 }), undefined)
  })
})

describe('include validation', () => {
  it('accepts one positive glob with brace alternation', () => {
    assert.equal(validateInclude('*.ts'), '*.ts')
    assert.equal(validateInclude('*.{js,jsx}'), '*.{js,jsx}')
    assert.equal(validateInclude('  '), undefined)
  })

  it('rejects negation and comma lists', () => {
    assert.throws(() => validateInclude('!*.ts'), /negated patterns/)
    assert.throws(() => validateInclude('*.ts,*.js'), /comma-separated list/)
  })
})

describe('native addon', () => {
  const root = mkdtempSync(join(tmpdir(), 'native-tools-'))
  mkdirSync(join(root, 'src'), { recursive: true })
  writeFileSync(join(root, 'src', 'a.ts'), 'const alpha = 1;\r\nconst beta = 2;\r\n')
  writeFileSync(join(root, 'src', 'b.json'), '{"name":"beta"}')
  writeFileSync(join(root, '.gitignore'), 'ignored/\n')
  mkdirSync(join(root, '.git'), { recursive: true })
  mkdirSync(join(root, 'ignored'), { recursive: true })
  writeFileSync(join(root, 'ignored', 'c.ts'), 'const alpha = 3;\n')

  after(() => {
    rmSync(root, { recursive: true, force: true })
  })

  nativeTest('grep returns line numbers, respects gitignore, and filters by glob', async () => {
    const native = loadNative()
    const all = await native.grep({ pattern: 'alpha', cwd: root, maxMatches: 10, maxLineBytes: 2000 })
    assert.equal(all.total, 1)
    assert.equal(all.hits[0]?.path, 'src/a.ts')
    assert.equal(all.hits[0]?.lineNumber, 1)
    assert.equal(all.hits[0]?.line, 'const alpha = 1;')

    const json = await native.grep({ pattern: 'beta', cwd: root, include: '*.json', maxMatches: 10, maxLineBytes: 2000 })
    assert.deepEqual(json.hits.map((entry) => entry.path), ['src/b.json'])
  })

  nativeTest('grep caps retained hits but counts every match', async () => {
    const native = loadNative()
    const capped = await native.grep({ pattern: 'const', cwd: root, maxMatches: 1, maxLineBytes: 2000 })
    assert.equal(capped.hits.length, 1)
    assert.equal(capped.total, 2)
  })

  nativeTest('grep truncates a long line and searches a single file', async () => {
    const native = loadNative()
    const truncated = await native.grep({ pattern: 'alpha', cwd: root, path: 'src/a.ts', maxMatches: 5, maxLineBytes: 8 })
    assert.equal(truncated.hits[0]?.line, 'const al (line truncated)')

    const missing = await native.grep({ pattern: 'nothing-here', cwd: root, maxMatches: 5, maxLineBytes: 100 })
    assert.equal(missing.total, 0)
  })

  nativeTest('grep rejects an invalid regular expression', async () => {
    const native = loadNative()
    await assert.rejects(() => native.grep({ pattern: '(', cwd: root, maxMatches: 5, maxLineBytes: 100 }), /pattern rejected/)
  })

  nativeTest('glob returns hidden files outside the VCS exclusions and sorts by mtime', async () => {
    const native = loadNative()
    const result = await native.glob({ pattern: '**/*.ts', cwd: root, maxResults: 10 })
    assert.deepEqual(result.paths.sort(), ['ignored/c.ts', 'src/a.ts'])
    assert.equal(result.root, '.')
  })

  nativeTest('glob keeps a root-relative pattern anchor', async () => {
    const native = loadNative()
    const result = await native.glob({ pattern: 'src/*.ts', cwd: root, path: 'src', maxResults: 10 })
    assert.deepEqual(result.paths, ['src/a.ts'])
    assert.equal(result.root, 'src')
  })

  nativeTest('read window honours offset, limit and the byte cap', async () => {
    const native = loadNative()
    const content = Array.from({ length: 5 }, (_unused, index) => `line ${index + 1}`).join('\n')
    const windowed = await native.readWindow({ content, offset: 2, limit: 2, maxLineLength: 2000, maxBytes: 51200 })
    assert.deepEqual(windowed.lines.map((line) => line.text), ['line 2', 'line 3'])
    assert.equal(windowed.totalLines, 5)

    const cramped = await native.readWindow({ content, offset: 1, limit: 5, maxLineLength: 2000, maxBytes: 12 })
    assert.deepEqual(cramped.lines.map((line) => line.number), [1])
    assert.equal(cramped.totalLines, 5)
  })

  nativeTest('read window keeps CRLF line endings out of the text and counts no phantom line', async () => {
    const native = loadNative()
    const windowed = await native.readWindow({ content: 'a\r\nb\r\n', offset: 1, limit: 10, maxLineLength: 2000, maxBytes: 51200 })
    assert.deepEqual(windowed.lines.map((line) => line.text), ['a', 'b'])
    assert.equal(windowed.totalLines, 2)
  })

  nativeTest('edit replaces the single literal match and restores CRLF', async () => {
    const native = loadNative()
    const replaced = await native.editContent({
      text: 'a\r\nb\r\n',
      oldString: 'b',
      newString: 'c',
      replaceAll: false,
    })
    assert.equal(replaced.outcome, 'ok')
    assert.equal(replaced.content, 'a\r\nc\r\n')
    assert.equal(replaced.replacements, 1)
  })

  nativeTest('edit reports ambiguity and absence instead of guessing', async () => {
    const native = loadNative()
    const ambiguous = await native.editContent({ text: 'x\nx\n', oldString: 'x', newString: 'y', replaceAll: false })
    assert.equal(ambiguous.outcome, 'ambiguous')
    assert.equal(ambiguous.replacements, 2)

    const missing = await native.editContent({ text: 'x\n', oldString: 'q', newString: 'y', replaceAll: false })
    assert.equal(missing.outcome, 'notFound')
  })

  nativeTest('a cancelled call is rejected through the abort token', async () => {
    const native = loadNative()
    const token = native.beginCall()
    native.cancelCall(token)
    await assert.rejects(
      () => native.grep({ pattern: 'a', cwd: root, maxMatches: 5, maxLineBytes: 100, cancel: token }),
      /aborted/,
    )
    native.endCall(token)
  })
})
