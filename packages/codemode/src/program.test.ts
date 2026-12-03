import assert from 'node:assert/strict'
import { readFile, unlink } from 'node:fs/promises'
import { describe, it } from 'node:test'

import { Context } from '@deepseek-ai/cordis'
import type { ContentBlock, ToolCallId } from '@deepseek-ai/dsh-llm'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolsService, { defineTool } from '@deepseek-ai/dsh-tools'
import type { ToolDefinition, ToolExecutionToken } from '@deepseek-ai/dsh-tools'
import { ToolExecutionPipeline } from '@deepseek-ai/dsh-tools/pipeline'

import { Config, programConfig, resolveSettings } from './config.js'
import type { PluginConfig } from './config.js'
import { DRAIN_GRACE_MS } from './dispatch.js'
import { elideLogs, formatProgramFailure, runProgram } from './program.js'
import type { ProgramDeps } from './program.js'
import type { PtcRunRequest, PtcRunResult, PtcRunSpec, PtcRuntimePort } from './ptc.js'

type Bindings = Record<string, (args: unknown) => Promise<unknown>>
type Program = (scope: { tools: Bindings }) => Promise<unknown>

class FakeRuntime implements PtcRuntimePort {
  readonly language = 'typescript'
  readonly isolation = 'fake'
  program: Program = async () => undefined
  logs: string[] = []
  resolved = 0
  runs = 0

  resolve(request: PtcRunRequest): PtcRunSpec {
    this.resolved += 1
    return { ...request, cwd: request.cwd ?? process.cwd(), timeoutMs: request.timeoutMs ?? 120_000 }
  }

  async run(spec: PtcRunSpec): Promise<PtcRunResult> {
    this.runs += 1
    const tools = spec.bindings.find(entry => entry.global === 'tools')?.functions ?? {}
    try {
      const value = await Promise.race([this.program({ tools }), abortOutcome(spec.signal)])
      return value === undefined ? { logs: this.logs } : { logs: this.logs, value: value as never }
    } catch (error) {
      return { logs: [], error: { kind: 'exception', message: error instanceof Error ? error.message : String(error) } }
    }
  }
}

function abortOutcome(signal: AbortSignal | undefined): Promise<never> {
  return new Promise<never>((_resolve, reject) => {
    if (signal === undefined) return
    const abort = (): void => {
      reject(new Error('the program was aborted'))
    }
    if (signal.aborted) {
      abort()
      return
    }
    signal.addEventListener('abort', abort, { once: true })
  })
}

function delay(ms: number, unref = false): Promise<void> {
  return new Promise(resolve => {
    const timer = setTimeout(resolve, ms)
    if (unref) timer.unref()
  })
}

function holdLoopOpen<T>(work: Promise<T>): Promise<T> {
  const handle = setTimeout(() => {}, 5_000)
  return work.finally(() => {
    clearTimeout(handle)
  })
}

interface MountOptions {
  readonly subCallTimeoutMs: number | null
  readonly config?: Partial<PluginConfig>
}

async function mount(options: MountOptions): Promise<ProgramDeps> {
  const ctx = new Context()
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolsService)
  for (const tool of [
    slowTool('slow', 120),
    slowTool('glacial', 1_200, true),
    stuckTool(),
    quickTool(),
    imageTool('shot', 'sha256:shot'),
    imageTool('photo', 'sha256:photo'),
    galleryTool(10),
    failingTool('fail'),
  ]) ctx.tools.register(tool)
  return {
    ctx,
    config: programConfig(resolveSettings(Config(options.config ?? {}), { warn: () => {} })),
    runtime: new FakeRuntime(),
    pipeline: new ToolExecutionPipeline(ctx),
    log: () => {},
    subCallTimeoutMs: options.subCallTimeoutMs,
  }
}

function slowTool(name: string, ms: number, unref = false): ToolDefinition {
  return defineTool({
    name,
    description: `Sleeps ${ms}ms.`,
    parameters: {},
    isConcurrencySafe: () => true,
    output: {
      schema: { type: 'object', additionalProperties: false, properties: { ok: { type: 'boolean', required: true } } },
      render: () => [{ type: 'text', text: 'ok' }],
    },
    execute: async () => {
      await delay(ms, unref)
      return { ok: true }
    },
  })
}

function stuckTool(): ToolDefinition {
  return defineTool({
    name: 'stuck',
    description: 'Never settles and ignores its signal.',
    parameters: {},
    isConcurrencySafe: () => true,
    output: {
      schema: { type: 'object', additionalProperties: false, properties: { ok: { type: 'boolean', required: true } } },
      render: () => [{ type: 'text', text: 'ok' }],
    },
    execute: (): Promise<{ ok: boolean }> => new Promise(() => {}),
  })
}

function quickTool(): ToolDefinition {
  return defineTool({
    name: 'quick',
    description: 'Returns the text it is given.',
    parameters: { text: { type: 'string', required: true } },
    isConcurrencySafe: () => true,
    output: {
      schema: { type: 'object', additionalProperties: false, properties: { text: { type: 'string', required: true } } },
      render: (_args, value) => [{ type: 'text', text: value.text }],
    },
    execute: async args => ({ text: args.text }),
  })
}

function imageTool(name: string, attachmentId: string): ToolDefinition {
  return defineTool({
    name,
    description: `Returns image ${attachmentId}.`,
    parameters: {},
    isConcurrencySafe: () => true,
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          image: {
            type: 'object',
            additionalProperties: false,
            required: true,
            properties: {
              attachmentId: { type: 'string', required: true },
              mediaType: { type: 'string', required: true },
              bytes: { type: 'integer', required: true },
              width: { type: 'integer', required: true },
              height: { type: 'integer', required: true },
            },
          },
        },
      },
      render: (_args, value): ContentBlock[] => [
        { type: 'text', text: 'image' },
        {
          type: 'image',
          attachment: {
            attachmentId: value.image.attachmentId,
            mediaType: 'image/png',
            bytes: value.image.bytes,
            width: value.image.width,
            height: value.image.height,
          },
        } as unknown as ContentBlock,
      ],
    },
    execute: async () => ({
      image: {
        attachmentId,
        mediaType: 'image/png',
        bytes: 12,
        width: 4,
        height: 3,
      },
    }),
  })
}

function galleryTool(count: number): ToolDefinition {
  return defineTool({
    name: 'gallery',
    description: `Returns ${count} images.`,
    parameters: {},
    isConcurrencySafe: () => true,
    output: {
      schema: { type: 'object', additionalProperties: false, properties: { ok: { type: 'boolean', required: true } } },
      render: (): ContentBlock[] => Array.from({ length: count }, (_, index) => ({
        type: 'image',
        attachment: {
          attachmentId: `sha256:gallery-${index}`,
          mediaType: 'image/png',
          bytes: 1,
          width: 1,
          height: 1,
        },
      } as unknown as ContentBlock)),
    },
    execute: async () => ({ ok: true }),
  })
}

function failingTool(name: string): ToolDefinition {
  return defineTool({
    name,
    description: 'Always fails.',
    parameters: {},
    isConcurrencySafe: () => true,
    output: {
      schema: { type: 'object', additionalProperties: false, properties: { ok: { type: 'boolean', required: true } } },
      render: () => [{ type: 'text', text: 'ok' }],
    },
    execute: async () => {
      throw new Error('boom')
    },
  })
}

function parent(signal: AbortSignal = new AbortController().signal): Parameters<typeof runProgram>[2] {
  return {
    callId: 'root-1' as unknown as ToolCallId,
    rootCallId: 'root-1' as unknown as ToolCallId,
    name: 'run_code',
    arguments: {},
    signal,
    token: Symbol('root') as unknown as ToolExecutionToken,
    deferContext: () => {},
    concludeTurn: () => {},
  }
}

interface AppendRecord {
  readonly type: string
  readonly data: unknown
}

function sessionParent(appends: AppendRecord[]): Parameters<typeof runProgram>[2] {
  const agent = { session: { append: (type: string, data: unknown): void => void appends.push({ type, data }) } }
  return { ...parent(), agent: agent as never }
}

function countedTool(name: string, onCall: () => void): ToolDefinition {
  return defineTool({
    name,
    description: `Counts calls to ${name}.`,
    parameters: { text: { type: 'string' } },
    isConcurrencySafe: () => true,
    output: {
      schema: { type: 'object', additionalProperties: false, properties: { ok: { type: 'boolean', required: true } } },
      render: () => [{ type: 'text', text: 'ok' }],
    },
    execute: async () => {
      onCall()
      return { ok: true }
    },
  })
}

function awaiting(tool: 'slow' | 'stuck' | 'glacial'): Program {
  return async scope => {
    const borrowed = scope.tools[tool]
    assert.ok(borrowed)
    await borrowed({})
    return null
  }
}

describe('elideLogs', () => {
  it('returns short output untouched', () => {
    assert.equal(elideLogs(['a', 'b'], 100), 'a\nb')
  })

  it('bounds a 40k-character log block and counts the omitted lines', () => {
    const logs = Array.from({ length: 800 }, (_, index) => `${index}: ${'x'.repeat(48)}`)
    assert.ok(logs.join('\n').length > 40_000)
    const elided = elideLogs(logs, 1_000)
    assert.ok(elided.length <= 1_000, 'the elided block fits the budget')
    const marker = /… \((\d+) of 800 log lines omitted\) …/u.exec(elided)
    assert.ok(marker, 'the elision is visible and states the count')
    assert.ok(Number(marker[1]) > 0, 'lines were actually omitted')
    assert.match(elided, /^0: x+$/mu, 'the head of the block survives')
    assert.match(elided, /799: x+$/u, 'the tail of the block survives')
  })

  it('keeps the marker when a single line overflows the budget', () => {
    const elided = elideLogs(['y'.repeat(5_000)], 100)
    assert.match(elided, /… \(1 of 1 log lines omitted\) …/u)
  })
})

describe('formatProgramFailure', () => {
  it('names the stalled call and bounds the captured output', () => {
    const text = formatProgramFailure({
      failure: { kind: 'exception', message: '[TOOL_TIMEOUT] slow exceeded 60000ms' },
      logs: Array.from({ length: 200 }, (_, index) => `line ${index} ${'z'.repeat(200)}`),
      stalls: ['slow exceeded 60000ms'],
      abandoned: [],
      sandbox: { mode: 'workspace-write', denied: false },
    }, 500)
    assert.match(text, /^code run failed \(exception\): \[TOOL_TIMEOUT\] slow exceeded 60000ms\n/u)
    assert.match(text, /\nNested calls stalled: slow exceeded 60000ms\.\n/u)
    assert.match(text, /Captured output:\n[\s\S]*log lines omitted[\s\S]*\nFile sandbox: workspace-write\.$/u)
    assert.ok(text.length < 1_000, 'the failure text stays inside the character budget')
  })

  it('names the calls that were still running when the program ended', () => {
    const text = formatProgramFailure({
      failure: { kind: 'exception', message: 'boom' },
      logs: [],
      stalls: [],
      abandoned: ['stuck', 'glacial'],
    }, 500)
    assert.equal(text, 'code run failed (exception): boom\nNested calls still running when the program ended: stuck, glacial.')
  })

  it('names the spill file after bounded captured output', () => {
    const logs = Array.from({ length: 100 }, (_, index) => `line ${index} ${'q'.repeat(50)}`)
    const text = formatProgramFailure({
      failure: { kind: 'exception', message: 'boom' },
      logs,
      stalls: [],
      abandoned: [],
      logSpill: '/tmp/full-logs.txt',
    }, 200)
    assert.match(text, /Captured output:\n[\s\S]*log lines omitted[\s\S]*\nFull output: \/tmp\/full-logs\.txt$/u)
  })

  it('omits the stall line when nothing stalled', () => {
    const text = formatProgramFailure({ failure: { kind: 'exception', message: 'boom' }, logs: [], stalls: [], abandoned: [] }, 500)
    assert.equal(text, 'code run failed (exception): boom')
  })
})

describe('runProgram', () => {
  it('reports which nested call stalled in the program failure text', async () => {
    const deps = await mount({ subCallTimeoutMs: 20 })
    ;(deps.runtime as FakeRuntime).program = awaiting('slow')
    await holdLoopOpen(assert.rejects(runProgram(deps, { code: 'await tools.slow({})', description: 'slow' }, parent()), (error: unknown) => {
      assert.ok(error instanceof Error)
      assert.match(error.message, /^code run failed \(exception\): \[TOOL_TIMEOUT\] slow: exceeded 20ms\n/u)
      assert.match(error.message, /Nested calls stalled: slow exceeded 20ms\./u)
      return true
    }))
  })

  it('settles at the deadline plus grace when a nested tool never settles', async () => {
    const deps = await mount({ subCallTimeoutMs: 30 })
    ;(deps.runtime as FakeRuntime).program = awaiting('stuck')
    const started = Date.now()
    await holdLoopOpen(assert.rejects(runProgram(deps, { code: 'await tools.stuck({})', description: 'stuck' }, parent()), (error: unknown) => {
      assert.ok(error instanceof Error)
      assert.match(error.message, /^code run failed \(exception\): \[TOOL_TIMEOUT\] stuck: exceeded 30ms\n/u)
      assert.match(error.message, /Nested calls stalled: stuck exceeded 30ms\./u)
      assert.match(error.message, /Nested calls still running when the program ended: stuck\./u)
      return true
    }))
    const elapsed = Date.now() - started
    assert.ok(elapsed < DRAIN_GRACE_MS + 400, `runProgram settled after ${elapsed}ms, inside the grace window`)
  })

  it('settles at the deadline plus grace when a cooperative tool outlasts it', async () => {
    const deps = await mount({ subCallTimeoutMs: 30 })
    ;(deps.runtime as FakeRuntime).program = awaiting('glacial')
    const started = Date.now()
    await holdLoopOpen(assert.rejects(runProgram(deps, { code: 'await tools.glacial({})', description: 'glacial' }, parent()), (error: unknown) => {
      assert.ok(error instanceof Error)
      assert.match(error.message, /Nested calls still running when the program ended: glacial\./u)
      return true
    }))
    const elapsed = Date.now() - started
    assert.ok(elapsed < 1_000, `runProgram settled after ${elapsed}ms, well before the 1200ms tool returned`)
  })

  it('settles at the abort plus grace when the parent signal stops the program', async () => {
    const deps = await mount({ subCallTimeoutMs: null })
    ;(deps.runtime as FakeRuntime).program = awaiting('stuck')
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 30)
    const started = Date.now()
    await holdLoopOpen(assert.rejects(runProgram(deps, { code: 'await tools.stuck({})', description: 'stuck' }, parent(controller.signal)), (error: unknown) => {
      assert.ok(error instanceof Error)
      assert.match(error.message, /^code run failed \(exception\): the program was aborted\n/u)
      assert.match(error.message, /Nested calls still running when the program ended: stuck\./u)
      return true
    }))
    clearTimeout(timer)
    const elapsed = Date.now() - started
    assert.ok(elapsed < DRAIN_GRACE_MS + 400, `runProgram settled after ${elapsed}ms, inside the grace window`)
  })

  it('allows one nested call in a program window too short for the per-minute budget', async () => {
    const deps = await mount({ subCallTimeoutMs: 20, config: { timeoutMs: 50, maxSubCallsPerMinute: 1_024 } })
    ;(deps.runtime as FakeRuntime).program = async scope => {
      const quick = scope.tools.quick
      assert.ok(quick)
      return await quick({ text: 'one' })
    }
    const output = await holdLoopOpen(runProgram(deps, { code: 'return tools.quick({ text: "one" })', description: 'quick' }, parent()))
    assert.deepEqual(output.result, { text: 'one' })
  })

  it('surfaces the image of a successful nested call', async () => {
    const deps = await mount({ subCallTimeoutMs: null })
    ;(deps.runtime as FakeRuntime).program = async scope => {
      const shot = scope.tools.shot
      assert.ok(shot)
      await shot({})
      return 'done'
    }
    const output = await holdLoopOpen(runProgram(deps, { code: 'await tools.shot({}); return "done"', description: 'image' }, parent()))
    assert.deepEqual(output.images, [{ attachmentId: 'sha256:shot', mediaType: 'image/png', bytes: 12, width: 4, height: 3 }])
  })

  it('does not fabricate an image from a returned attachment reference', async () => {
    const deps = await mount({ subCallTimeoutMs: null })
    ;(deps.runtime as FakeRuntime).program = async () => ({ image: { attachmentId: 'sha256:returned', mediaType: 'image/png', bytes: 9, width: 2, height: 2 } })
    const output = await holdLoopOpen(runProgram(deps, { code: 'return value', description: 'returned reference' }, parent()))
    assert.equal(output.images, undefined)
    assert.equal(output.imagesWithheld, undefined)
  })

  it('does not fabricate an image from a logged attachment reference', async () => {
    const deps = await mount({ subCallTimeoutMs: null })
    ;(deps.runtime as FakeRuntime).logs = ["{ attachmentId: 'sha256:logged', mediaType: 'image/png', bytes: 5, width: 1, height: 1 }"]
    ;(deps.runtime as FakeRuntime).program = async () => 'done'
    const output = await holdLoopOpen(runProgram(deps, { code: 'console.log(value)', description: 'logged reference' }, parent()))
    assert.equal(output.images, undefined)
  })

  it('surfaces a nested image once even when the program returns its reference twice', async () => {
    const deps = await mount({ subCallTimeoutMs: null })
    ;(deps.runtime as FakeRuntime).program = async scope => {
      const photo = scope.tools.photo
      assert.ok(photo)
      await photo({})
      return await photo({})
    }
    const output = await holdLoopOpen(runProgram(deps, { code: 'await tools.photo({}); return await tools.photo({})', description: 'dedupe' }, parent()))
    assert.equal(output.images?.length, 1)
    assert.equal(output.images?.[0]?.attachmentId, 'sha256:photo')
  })

  it('caps the images a nested call returns and names how many were withheld', async () => {
    const deps = await mount({ subCallTimeoutMs: null })
    ;(deps.runtime as FakeRuntime).program = async scope => {
      const gallery = scope.tools.gallery
      assert.ok(gallery)
      await gallery({})
      return 'done'
    }
    const output = await holdLoopOpen(runProgram(deps, { code: 'await tools.gallery({}); return "done"', description: 'cap' }, parent()))
    assert.equal(output.images?.length, 8)
    assert.equal(output.images?.[0]?.attachmentId, 'sha256:gallery-0')
    assert.equal(output.imagesWithheld, 2)
  })

  it('reports nested failures the program caught on the success path', async () => {
    const deps = await mount({ subCallTimeoutMs: null })
    ;(deps.runtime as FakeRuntime).program = async scope => {
      const fail = scope.tools.fail
      assert.ok(fail)
      try {
        await fail({})
      } catch {}
      return 'survived'
    }
    const output = await holdLoopOpen(runProgram(deps, { code: 'try { await tools.fail({}) } catch {} return "survived"', description: 'caught' }, parent()))
    assert.deepEqual(output.failures, [{ name: 'fail', code: 'TOOL_FAILURE' }])
  })

  it('reports a caught timeout on the success path', async () => {
    const deps = await mount({ subCallTimeoutMs: 10 })
    ;(deps.runtime as FakeRuntime).program = async scope => {
      const slow = scope.tools.slow
      assert.ok(slow)
      try {
        await slow({})
      } catch {}
      return 'survived'
    }
    const output = await holdLoopOpen(runProgram(deps, { code: 'try { await tools.slow({}) } catch {} return "survived"', description: 'caught timeout' }, parent()))
    assert.deepEqual(output.failures, [{ name: 'slow', code: 'TOOL_TIMEOUT' }])
  })

  it('does not add the caught-failure line when the program itself fails', async () => {
    const deps = await mount({ subCallTimeoutMs: null })
    ;(deps.runtime as FakeRuntime).program = async scope => {
      const fail = scope.tools.fail
      assert.ok(fail)
      await fail({})
      return 'unreachable'
    }
    await holdLoopOpen(assert.rejects(runProgram(deps, { code: 'await tools.fail({})', description: 'failure' }, parent()), (error: unknown) => {
      assert.ok(error instanceof Error)
      assert.match(error.message, /code run failed \(exception\)/u)
      assert.doesNotMatch(error.message, /Caught nested/u)
      return true
    }))
  })

  it('spills a truncated result to a file that holds the complete text', async () => {
    const deps = await mount({ subCallTimeoutMs: null, config: { maxResultChars: 1_000 } })
    const value = 'x'.repeat(200_000)
    ;(deps.runtime as FakeRuntime).program = async () => value
    const output = await holdLoopOpen(runProgram(deps, { code: 'return big', description: 'spill' }, parent()))
    assert.ok(output.resultSpill !== undefined)
    try {
      assert.equal(await readFile(output.resultSpill, 'utf8'), value)
      assert.ok(!output.resultSpill.startsWith(process.cwd()), 'the spill file is outside the workspace')
    } finally {
      await unlink(output.resultSpill).catch(() => {})
    }
  })

  it('spills truncated logs and leaves a fitting result alone', async () => {
    const deps = await mount({ subCallTimeoutMs: null, config: { maxResultChars: 1_000 } })
    const logs = ['y'.repeat(20_000)]
    ;(deps.runtime as FakeRuntime).logs = logs
    ;(deps.runtime as FakeRuntime).program = async () => 'small'
    const output = await holdLoopOpen(runProgram(deps, { code: 'return "small"', description: 'log spill' }, parent()))
    assert.equal(output.resultSpill, undefined)
    assert.ok(output.logSpill !== undefined)
    try {
      assert.equal(await readFile(output.logSpill, 'utf8'), logs.join('\n'))
    } finally {
      await unlink(output.logSpill).catch(() => {})
    }
  })

  it('redacts runtime frames from a failing program while keeping the tool message', async () => {
    const deps = await mount({ subCallTimeoutMs: null })
    const frame = 'at bindingFailure (file:///C:/Users/testuser/AppData/Local/Programs/DeepSeek%20Harness/resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-ptc-runtime-node/lib/process.js:1074:22)'
    ;(deps.runtime as FakeRuntime).program = async () => {
      throw new Error(`[TOOL_FAILURE] read: cannot read "src/x.ts": not found\n    ${frame}`)
    }
    await holdLoopOpen(assert.rejects(runProgram(deps, { code: 'throw new Error("boom")', description: 'redact' }, parent()), (error: unknown) => {
      assert.ok(error instanceof Error)
      assert.match(error.message, /cannot read "src\/x\.ts": not found/u)
      assert.doesNotMatch(error.message, /app\.asar/u)
      assert.doesNotMatch(error.message, /file:\/\//u)
      return true
    }))
  })
})

describe('runProgram ambient gate', () => {
  it('refuses a program that imports before the runtime starts', async () => {
    const deps = await mount({ subCallTimeoutMs: null })
    const appends: AppendRecord[] = []
    let dispatched = 0
    deps.ctx.tools.register(countedTool('read', () => (dispatched += 1)))
    deps.ctx.tools.register(countedTool('write', () => (dispatched += 1)))
    await holdLoopOpen(assert.rejects(runProgram(deps, { code: "await import('node:fs')", description: 'write a file' }, sessionParent(appends)), (error: unknown) => {
      assert.ok(error instanceof Error)
      assert.equal(
        error.message,
        "[AMBIENT_ACCESS] dynamic import at line 1, column 7: `import('node:fs')` is not available in a program. Use the bound tools — `tools.read`, `tools.write` — so the call goes through approval and the change is recorded.",
      )
      return true
    }))
    const runtime = deps.runtime as FakeRuntime
    assert.equal(runtime.resolved, 0, 'the runtime never resolved a spec')
    assert.equal(runtime.runs, 0, 'the runtime never started a program')
    assert.equal(dispatched, 0, 'no nested tool was dispatched')
    assert.deepEqual(appends, [], 'no dispatch record was appended')
  })

  it('falls back to the bound tools when no write tool is bound', async () => {
    const deps = await mount({ subCallTimeoutMs: null })
    await holdLoopOpen(assert.rejects(runProgram(deps, { code: 'process.exit(1)', description: 'exit' }, parent()), (error: unknown) => {
      assert.ok(error instanceof Error)
      assert.match(error.message, /^\[AMBIENT_ACCESS\] process global at line 1, column 1: `process` is not available in a program\. Use the bound tools so the call goes through approval and the change is recorded\.$/u)
      return true
    }))
    assert.equal((deps.runtime as FakeRuntime).runs, 0)
  })

  it('runs the program when allowAmbientAccess is enabled', async () => {
    const deps = await mount({ subCallTimeoutMs: null, config: { allowAmbientAccess: true } })
    ;(deps.runtime as FakeRuntime).program = async () => 42
    const output = await holdLoopOpen(runProgram(deps, { code: "return await import('node:fs')", description: 'allowed' }, parent()))
    assert.equal(output.result, 42)
    assert.equal((deps.runtime as FakeRuntime).runs, 1)
  })

  it('still runs a program that only uses the bound tools', async () => {
    const deps = await mount({ subCallTimeoutMs: null })
    ;(deps.runtime as FakeRuntime).program = async scope => {
      const quick = scope.tools.quick
      assert.ok(quick)
      return await quick({ text: 'one' })
    }
    const output = await holdLoopOpen(runProgram(deps, { code: 'return tools.quick({ text: "one" })', description: 'quick' }, parent()))
    assert.deepEqual(output.result, { text: 'one' })
    assert.equal((deps.runtime as FakeRuntime).runs, 1)
  })
})
