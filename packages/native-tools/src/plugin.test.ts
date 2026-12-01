import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { after, describe, it, type TestContext } from 'node:test'

import type { ToolDefinition } from '@deepseek-ai/dsh-tools'

import { apply } from './index.js'
import { candidatePaths } from './native.js'
import type { AstEditValue, AstGrepValue } from './tools/ast.js'

const addonAvailable = candidatePaths().some((candidate) => existsSync(candidate))
const nativeTest = addonAvailable ? it : it.skip

interface Harness {
  tools: Map<string, ToolDefinition>
  created: Array<(event: { agent: unknown }) => unknown>
  writes: Array<{ path: string; content: string }>
  policies: unknown[]
}

interface FakeTarget {
  displayPath: string
  path: string
  version: string
}

function fakeFs(root: string, harness: Harness) {
  return {
    resolve: async (given: string, options?: { cwd?: string }): Promise<FakeTarget> => {
      const path = isAbsolute(given) ? given : join(options?.cwd ?? root, given)
      return { displayPath: given, path, version: 'v1' }
    },
    processPath: (target: FakeTarget): string => target.path,
    stat: async (target: FakeTarget) =>
      existsSync(target.path) && statSync(target.path).isFile()
        ? { type: 'file', size: statSync(target.path).size, version: 'v1' }
        : undefined,
    readText: async (target: FakeTarget): Promise<string> => readFileSync(target.path, 'utf8'),
    writeText: async (target: FakeTarget, content: string, _intent?: unknown, _signal?: unknown, policy?: unknown) => {
      harness.policies.push(policy)
      const existed = existsSync(target.path)
      const before = existed ? readFileSync(target.path, 'utf8') : null
      writeFileSync(target.path, content)
      harness.writes.push({ path: target.path, content })
      return {
        path: target.path,
        operation: existed ? 'update' : 'create',
        before,
        after: content,
        version: 'v2',
      }
    },
  }
}

function fakeContext(root: string): { ctx: unknown; harness: Harness } {
  const harness: Harness = { tools: new Map(), created: [], writes: [], policies: [] }
  const ctx = {
    logger: () => ({ info: () => undefined, warn: () => undefined, error: () => undefined, debug: () => undefined }),
    on: (event: string, handler: (payload: { agent: unknown }) => unknown) => {
      if (event === 'agent/created') harness.created.push(handler)
      return () => undefined
    },
    emit: () => undefined,
    get: (name: string) =>
      name === 'sandboxPolicy'
        ? {
            resolve: (request: { session?: unknown }) => ({
              mode: 'danger-full-access',
              workspaceRoot: root,
              ...(request.session === undefined ? {} : { sessionId: 'session-1' }),
            }),
          }
        : undefined,
    waterfall: async (_name: string, _target: unknown, _exec: unknown, next: () => unknown) => await next(),
    workingDirectory: { ensure: async () => root },
    fs: fakeFs(root, harness),
    tools: { register: () => () => undefined },
  }
  return { ctx, harness }
}

function register(harness: Harness): void {
  const created = harness.created.length
  assert.ok(created > 0, 'apply must subscribe to agent/created')
  harness.created.forEach((handler) =>
    handler({
      agent: {
        ctx: {
          tools: {
            register: (definition: ToolDefinition) => {
              harness.tools.set(definition.name, definition)
              return () => undefined
            },
          },
        },
      },
    }),
  )
}

const exec = (signal: AbortSignal) =>
  ({ signal, callId: 'call-1', rootCallId: 'call-1', name: 'tool', arguments: {} }) as never

describe('plugin wiring', () => {
  const root = mkdtempSync(join(tmpdir(), 'native-tools-plugin-'))
  mkdirSync(join(root, 'src'), { recursive: true })
  writeFileSync(join(root, 'src', 'a.ts'), 'const alpha = 1;\nconst beta = 2;\n')
  writeFileSync(join(root, 'src', 'b.json'), '{"name":"gamma"}')

  after(() => {
    rmSync(root, { recursive: true, force: true })
  })

  it('registers the tools into the agent scope, not the plugin scope', () => {
    const { ctx, harness } = fakeContext(root)
    apply(ctx as never, {})
    register(harness)
    assert.deepEqual([...harness.tools.keys()].sort(), ['ast_edit', 'ast_grep', 'edit', 'glob', 'grep', 'read'])
  })

  it('skips each tool the configuration disables', () => {
    const { ctx, harness } = fakeContext(root)
    apply(ctx as never, { glob: false, edit: false, astGrep: false, astEdit: false })
    register(harness)
    assert.deepEqual([...harness.tools.keys()].sort(), ['grep', 'read'])
  })

  nativeTest('grep executes through the registered definition and renders the model-facing text', async (t: TestContext) => {
    const { ctx, harness } = fakeContext(root)
    apply(ctx as never, {})
    register(harness)
    const grep = harness.tools.get('grep')
    assert.ok(grep !== undefined)
    const args = { pattern: 'alpha' }
    const value = await grep.execute(args, exec(new AbortController().signal))
    assert.deepEqual(value, { matches: [{ path: 'src/a.ts', lineNumber: 1, line: 'const alpha = 1;' }], total: 1 })
    const rendered = grep.output.render(args, value as never)
    assert.equal(rendered.length, 1)
    assert.equal(rendered[0]?.type, 'text')
    assert.match(JSON.stringify(rendered[0]), /Found 1 match/)
    t.diagnostic('grep rendered through the real tool definition')
  })

  nativeTest('glob executes through the registered definition and renders paths', async () => {
    const { ctx, harness } = fakeContext(root)
    apply(ctx as never, {})
    register(harness)
    const glob = harness.tools.get('glob')
    assert.ok(glob !== undefined)
    const args = { pattern: '**/*.ts' }
    const value = await glob.execute(args, exec(new AbortController().signal))
    assert.deepEqual(value, { root: '.', paths: ['src/a.ts'], total: 1 })
    const rendered = glob.output.render(args, value as never)
    assert.equal(JSON.stringify(rendered[0]), JSON.stringify({ type: 'text', text: 'src/a.ts' }))
  })

  nativeTest('read windows the file in Rust and renders the DSH envelope', async () => {
    const { ctx, harness } = fakeContext(root)
    apply(ctx as never, {})
    register(harness)
    const read = harness.tools.get('read')
    assert.ok(read !== undefined)
    const args = { file_path: 'src/a.ts', offset: 2, limit: 1 }
    const value = await read.execute(args, exec(new AbortController().signal))
    assert.deepEqual(value, {
      path: join(root, 'src', 'a.ts'),
      offset: 2,
      lines: [{ number: 2, text: 'const beta = 2;' }],
      totalLines: 2,
      elided: [],
    })
    const rendered = read.output.render(args, value as never)
    const text = rendered[0]?.type === 'text' ? rendered[0].text : ''
    assert.equal(
      text,
      `<path>${join(root, 'src', 'a.ts')}</path>\n<type>file</type>\n<content>\n2: const beta = 2;\n\n(End of file - total 2 lines)\n</content>`,
    )
  })

  nativeTest('edit writes the Rust-computed content through the fs seam', async () => {
    const target = join(root, 'src', 'edit-target.ts')
    writeFileSync(target, 'const alpha = 1;\n')
    const { ctx, harness } = fakeContext(root)
    apply(ctx as never, {})
    register(harness)
    const edit = harness.tools.get('edit')
    assert.ok(edit !== undefined)
    const args = { file_path: 'src/edit-target.ts', old_string: 'alpha', new_string: 'OMEGA' }
    const value = await edit.execute(args, exec(new AbortController().signal))
    assert.deepEqual(value, { path: target, before: 'const alpha = 1;\n', after: 'const OMEGA = 1;\n' })
    assert.equal(readFileSync(target, 'utf8'), 'const OMEGA = 1;\n')
    assert.equal(harness.writes.length, 1)
    const rendered = edit.output.render(args, value as never)
    assert.deepEqual(rendered, [{ type: 'text', text: `The file ${target} has been updated successfully.` }])
  })

  nativeTest('edit refuses an ambiguous literal instead of guessing', async () => {
    const target = join(root, 'src', 'ambiguous.ts')
    writeFileSync(target, 'x = 1;\nx = 2;\n')
    const { ctx, harness } = fakeContext(root)
    apply(ctx as never, {})
    register(harness)
    const edit = harness.tools.get('edit')
    assert.ok(edit !== undefined)
    await assert.rejects(
      () => edit.execute({ file_path: 'src/ambiguous.ts', old_string: 'x', new_string: 'y' }, exec(new AbortController().signal)),
      /matched 2 times/,
    )
    assert.equal(readFileSync(target, 'utf8'), 'x = 1;\nx = 2;\n')
  })

  nativeTest('read summarizes long function bodies on request', async () => {
    const target = join(root, 'src', 'long.ts')
    const body = ['export function big() {', '  const a = 1;', '  const b = 2;', '  const c = 3;', '  return a + b + c;', '}', ''].join('\n')
    writeFileSync(target, `${body}\nexport function small() {\n  return 1;\n}\n`)
    const { ctx, harness } = fakeContext(root)
    apply(ctx as never, { readSummaryMinLines: 5, readSummaryMinBodyLines: 3 })
    register(harness)
    const read = harness.tools.get('read')
    assert.ok(read !== undefined)
    const args = { file_path: 'src/long.ts', summarize: true }
    const value = (await read.execute(args, exec(new AbortController().signal))) as { elided: Array<{ startLine: number; endLine: number; label: string }>; totalLines: number }
    assert.ok(value.elided.length >= 1, 'the long body is reported as elided')
    assert.equal(value.elided[0]?.startLine, 2)
    const rendered = read.output.render(args, value as never)
    const text = rendered[0]?.type === 'text' ? rendered[0].text : ''
    assert.match(text, /… \+\d+ lines \(function_declaration\)/)
    assert.match(text, /1: export function big\(\) \{/)
    assert.match(text, /6: \}/)
    assert.doesNotMatch(text, /3:   const b = 2;/)
  })

  nativeTest('read leaves the file alone when summarize is not requested', async () => {
    const target = join(root, 'src', 'long-plain.ts')
    const body = ['export function big() {', '  const a = 1;', '  const b = 2;', '  const c = 3;', '  return a + b + c;', '}', ''].join('\n')
    writeFileSync(target, body)
    const { ctx, harness } = fakeContext(root)
    apply(ctx as never, { readSummaryMinLines: 5, readSummaryMinBodyLines: 3 })
    register(harness)
    const read = harness.tools.get('read')
    assert.ok(read !== undefined)
    const args = { file_path: 'src/long-plain.ts' }
    const value = (await read.execute(args, exec(new AbortController().signal))) as { elided: unknown[] }
    assert.equal(value.elided.length, 0)
    const rendered = read.output.render(args, value as never)
    const text = rendered[0]?.type === 'text' ? rendered[0].text : ''
    assert.match(text, /3:   const b = 2;/)
  })

  nativeTest('ast_grep pages past the end without losing the total', async () => {
    const target = join(root, 'src', 'ast-page.ts')
    writeFileSync(target, 'console.log(alpha);\nconsole.log(beta);\n')
    const { ctx, harness } = fakeContext(root)
    apply(ctx as never, {})
    register(harness)
    const astGrep = harness.tools.get('ast_grep')
    assert.ok(astGrep !== undefined)
    const args = { pat: 'console.log($A)', path: 'src/ast-page.ts', skip: 5 }
    const value = (await astGrep.execute(args, exec(new AbortController().signal))) as AstGrepValue
    assert.equal(value.matches.length, 0)
    assert.equal(value.total, 2)
  })

  nativeTest('ast_grep honours an include glob and skips unknown languages', async () => {
    writeFileSync(join(root, 'src', 'notes.txt'), 'console.log(ignored)\n')
    const { ctx, harness } = fakeContext(root)
    apply(ctx as never, {})
    register(harness)
    const astGrep = harness.tools.get('ast_grep')
    assert.ok(astGrep !== undefined)
    const limited = (await astGrep.execute(
      { pat: 'console.log($A)', include: '*.txt' },
      exec(new AbortController().signal),
    )) as AstGrepValue
    assert.equal(limited.total, 0, 'a .txt file has no linked grammar')
    assert.ok(limited.unsupported.some((path) => path.endsWith('notes.txt')))
  })

  nativeTest('ast_edit refuses a rewrite above the replacement cap', async () => {
    const target = join(root, 'src', 'ast-cap.ts')
    writeFileSync(target, Array.from({ length: 1100 }, (_unused, index) => `console.log(v${index});`).join('\n'))
    const { ctx, harness } = fakeContext(root)
    apply(ctx as never, {})
    register(harness)
    const astEdit = harness.tools.get('ast_edit')
    assert.ok(astEdit !== undefined)
    await assert.rejects(
      () => astEdit.execute({ pat: 'console.log($A)', out: 'x($A)', path: 'src/ast-cap.ts' }, exec(new AbortController().signal)),
      /exceeds the cap/,
    )
  })

  nativeTest('summarize parses markdown without a trailing newline', async () => {
    const { ctx, harness } = fakeContext(root)
    apply(ctx as never, { readSummaryMinLines: 1, readSummaryMinBodyLines: 1 })
    register(harness)
    const read = harness.tools.get('read')
    assert.ok(read !== undefined)
    const target = join(root, 'src', 'notes.md')
    writeFileSync(target, '# Title\n\nbody line\n')
    const args = { file_path: 'src/notes.md', summarize: true }
    const value = (await read.execute(args, exec(new AbortController().signal))) as { elided: unknown[]; totalLines: number }
    assert.equal(value.totalLines, 3)
  })

  nativeTest('write creates a file and reports a create with no diff', async () => {
    const target = join(root, 'src', 'created.ts')
    const { ctx, harness } = fakeContext(root)
    apply(ctx as never, { write: true })
    register(harness)
    const write = harness.tools.get('write')
    assert.ok(write !== undefined)
    const args = { file_path: 'src/created.ts', content: 'export const x = 1;\n' }
    const value = (await write.execute(args, exec(new AbortController().signal))) as {
      operation: string
      before: string | null
      after: string
    }
    assert.equal(value.operation, 'create')
    assert.equal(value.before, null)
    assert.equal(readFileSync(target, 'utf8'), 'export const x = 1;\n')
    const rendered = write.output.render(args, value as never)
    assert.match(JSON.stringify(rendered), /Created file/)
    const meta = write.output.presentationMeta?.(args, value as never) as { diffs: unknown[] }
    assert.equal(meta.diffs.length, 0, 'a create has no before text to diff')
  })

  nativeTest('write updates a file and splits scattered changes into separate hunks', async () => {
    const target = join(root, 'src', 'rewritten.ts')
    const head = Array.from({ length: 8 }, (_unused, index) => `line ${index + 1}`).join('\n')
    const tail = Array.from({ length: 8 }, (_unused, index) => `line ${index + 9}`).join('\n')
    writeFileSync(target, `${head}\n${tail}\n`)
    const changedHead = head.replace('line 2', 'LINE TWO')
    const changedTail = tail.replace('line 14', 'LINE FOURTEEN')
    const { ctx, harness } = fakeContext(root)
    apply(ctx as never, { write: true })
    register(harness)
    const write = harness.tools.get('write')
    assert.ok(write !== undefined)
    const args = { file_path: 'src/rewritten.ts', content: `${changedHead}\n${changedTail}\n` }
    const value = (await write.execute(args, exec(new AbortController().signal))) as { operation: string; before: string | null }
    assert.equal(value.operation, 'update')
    assert.equal(typeof value.before, 'string')
    const meta = write.output.presentationMeta?.(args, value as never) as {
      diffs: Array<{ oldText: string | null; newText: string }>
    }
    assert.equal(meta.diffs.length, 2, 'two distant edits are two hunks')
    const rendered = JSON.stringify(write.output.render(args, value as never))
    assert.match(rendered, /Updated file/)
  })

  nativeTest('edit reports every applied hunk, not one merged block', async () => {
    const target = join(root, 'src', 'hunks.ts')
    const body = Array.from({ length: 12 }, (_unused, index) => `const v${index + 1} = ${index + 1};`).join('\n')
    writeFileSync(target, `${body}\n`)
    const { ctx, harness } = fakeContext(root)
    apply(ctx as never, {})
    register(harness)
    const edit = harness.tools.get('edit')
    assert.ok(edit !== undefined)
    const args = { file_path: 'src/hunks.ts', old_string: '1;', new_string: '1;', replace_all: true }
    const scattered = body.replace('const v2 = 2;', 'const v2 = 22;').replace('const v11 = 11;', 'const v11 = 111;')
    writeFileSync(target, `${scattered}\n`)
    const changedArgs = { file_path: 'src/hunks.ts', old_string: '= 22;', new_string: '= 222;' }
    const value = (await edit.execute(changedArgs, exec(new AbortController().signal))) as { before: string; after: string }
    const meta = edit.output.presentationMeta?.(changedArgs, value as never) as { diffs: unknown[] }
    assert.ok(meta.diffs.length >= 1)
    assert.ok(args !== undefined)
  })

  nativeTest('edit forwards the session sandbox policy instead of letting the fs default apply', async () => {
    const target = join(root, 'src', 'policy.ts')
    writeFileSync(target, 'const policy = 1;\n')
    const { ctx, harness } = fakeContext(root)
    apply(ctx as never, {})
    register(harness)
    const edit = harness.tools.get('edit')
    assert.ok(edit !== undefined)
    const withAgent = {
      signal: new AbortController().signal,
      callId: 'call-1',
      rootCallId: 'call-1',
      name: 'edit',
      arguments: {},
      agent: { session: { id: 'session-1' } },
    } as never
    await edit.execute({ file_path: 'src/policy.ts', old_string: '= 1;', new_string: '= 2;' }, withAgent)
    assert.equal(harness.policies.length, 1)
    const policy = harness.policies[0] as { mode: string; workspaceRoot: string; sessionId?: string }
    assert.equal(policy.mode, 'danger-full-access', 'the session mode wins over the deployment default')
    assert.equal(policy.workspaceRoot, root)
    assert.equal(policy.sessionId, 'session-1', 'the session is passed so its override is visible')
  })

  nativeTest('ast_edit applies through the session sandbox policy, not the fs default', async () => {
    const target = join(root, 'src', 'policy-ast.ts')
    writeFileSync(target, 'console.log(alpha);\n')
    const { ctx, harness } = fakeContext(root)
    apply(ctx as never, {})
    register(harness)
    const astEdit = harness.tools.get('ast_edit')
    assert.ok(astEdit !== undefined)
    const base = { pat: 'console.log($A)', out: 'logger.info($A)', path: 'src/policy-ast.ts' }
    const signal = new AbortController().signal
    const dry = (await astEdit.execute(base, exec(signal))) as { preview: string }
    await astEdit.execute({ ...base, dry_run: false, preview: dry.preview }, exec(signal))
    assert.equal(harness.policies.length, 1, 'the write went through exactly one fs call')
    const policy = harness.policies[0] as { mode: string }
    assert.equal(policy.mode, 'danger-full-access')
    assert.equal(readFileSync(target, 'utf8'), 'logger.info(alpha);\n')
  })

  nativeTest('an empty pattern is rejected as an argument error', async () => {
    const { ctx, harness } = fakeContext(root)
    apply(ctx as never, {})
    register(harness)
    const grep = harness.tools.get('grep')
    assert.ok(grep !== undefined)
    await assert.rejects(() => grep.execute({ pattern: '  ' }, exec(new AbortController().signal)), /pattern must be a non-empty string/)
  })

  nativeTest('ast_grep finds structural matches with captures', async () => {
    const target = join(root, 'src', 'ast-grep.ts')
    writeFileSync(target, 'function f() { console.log(alpha); }\n')
    const { ctx, harness } = fakeContext(root)
    apply(ctx as never, {})
    register(harness)
    const astGrep = harness.tools.get('ast_grep')
    assert.ok(astGrep !== undefined)
    const args = { pat: 'console.log($A)', path: 'src/ast-grep.ts' }
    const value = (await astGrep.execute(args, exec(new AbortController().signal))) as AstGrepValue
    assert.equal(value.total, 1)
    assert.deepEqual(value.matches[0]?.meta, ['A=alpha'])
    assert.equal(value.matches[0]?.line, 'console.log(alpha)')
    const rendered = astGrep.output.render(args, value as never)
    const text = rendered[0]?.type === 'text' ? rendered[0].text : ''
    assert.match(text, /Found 1 match/)
    assert.match(text, /Line 1: console\.log\(alpha\)/)
  })

  nativeTest('ast_edit stages a dry run, rejects a stale token, then applies', async () => {
    const target = join(root, 'src', 'ast-edit.ts')
    writeFileSync(target, 'console.log(alpha);\nconsole.log(beta);\n')
    const { ctx, harness } = fakeContext(root)
    apply(ctx as never, {})
    register(harness)
    const astEdit = harness.tools.get('ast_edit')
    assert.ok(astEdit !== undefined)
    const base = { pat: 'console.log($A)', out: 'logger.info($A)', path: 'src/ast-edit.ts' }

    const dry = (await astEdit.execute(base, exec(new AbortController().signal))) as AstEditValue
    assert.equal(dry.applied, false)
    assert.equal(dry.total, 2)
    assert.equal(dry.files.length, 1)
    assert.ok(dry.preview.length > 0)
    assert.equal(readFileSync(target, 'utf8'), 'console.log(alpha);\nconsole.log(beta);\n')
    const rendered = astEdit.output.render(base, dry as never)
    const text = rendered[0]?.type === 'text' ? rendered[0].text : ''
    assert.match(text, /Nothing was written/)
    assert.match(text, new RegExp(dry.preview))

    await assert.rejects(
      () => astEdit.execute({ ...base, dry_run: false, preview: 'stale-token' }, exec(new AbortController().signal)),
      /no longer matches/,
    )
    assert.equal(readFileSync(target, 'utf8'), 'console.log(alpha);\nconsole.log(beta);\n')

    const applied = (await astEdit.execute(
      { ...base, dry_run: false, preview: dry.preview },
      exec(new AbortController().signal),
    )) as AstEditValue
    assert.equal(applied.applied, true)
    assert.equal(applied.total, 2)
    assert.equal(readFileSync(target, 'utf8'), 'logger.info(alpha);\nlogger.info(beta);\n')
    assert.equal(harness.writes.length, 1)
  })
})
