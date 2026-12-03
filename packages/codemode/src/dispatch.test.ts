import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { Context } from '@deepseek-ai/cordis'
import type { ContentBlock, ToolCallId } from '@deepseek-ai/dsh-llm'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolsService, { defineTool } from '@deepseek-ai/dsh-tools'
import type { ToolDefinition, ToolExecutionToken } from '@deepseek-ai/dsh-tools'
import { ToolExecutionPipeline } from '@deepseek-ai/dsh-tools/pipeline'

import {
  DEFAULT_SUB_CALL_TIMEOUT_MS,
  DRAIN_GRACE_MS,
  NestedDispatcher,
  TOOL_FAILURE_CODES,
  ToolCallFailure,
  resolveDrainGraceMs,
  resolveSubCallDeadline,
  toolFailureCode,
} from './dispatch.js'
import type { DispatchDeps } from './dispatch.js'
import { AttemptBudget } from './limits.js'

interface AppendRecord {
  readonly type: string
  readonly data: unknown
}

interface Harness {
  readonly dispatcher: NestedDispatcher
  readonly appends: AppendRecord[]
  readonly ctx: Context
  readonly session: { append: (type: string, data: unknown) => void }
}

const SIGNAL = new AbortController().signal

function delay(ms: number): Promise<void> {
  return new Promise(resolve => {
    setTimeout(resolve, ms)
  })
}

function holdLoopOpen<T>(work: Promise<T>): Promise<T> {
  const handle = setTimeout(() => {}, 5_000)
  return work.finally(() => {
    clearTimeout(handle)
  })
}

function drain(harness: Harness): Promise<void> {
  return holdLoopOpen(harness.dispatcher.drain())
}

function wrapWaterfall(ctx: Context, event: string, ms: number): void {
  const bus = ctx as unknown as { waterfall: (...args: unknown[]) => Promise<unknown> }
  const original = bus.waterfall.bind(ctx)
  bus.waterfall = async (...args: unknown[]) => {
    if (args[1] === event) await delay(ms)
    return await original(...args)
  }
}

async function services(): Promise<Context> {
  const ctx = new Context()
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolsService)
  return ctx
}

async function harnessFor(tools: readonly ToolDefinition[], overrides: Partial<DispatchDeps> = {}, signal: AbortSignal = SIGNAL): Promise<Harness> {
  const ctx = await services()
  for (const tool of tools) ctx.tools.register(tool)
  const appends: AppendRecord[] = []
  const session = {
    append: (type: string, data: unknown) => {
      appends.push({ type, data })
    },
  }
  const dispatcher = new NestedDispatcher({
    ctx,
    pipeline: new ToolExecutionPipeline(ctx),
    budget: new AttemptBudget(1_024, 120_000),
    maxParallel: 10,
    subCallTimeoutMs: DEFAULT_SUB_CALL_TIMEOUT_MS,
    programTimeoutMs: 120_000,
    parent: {
      callId: 'root-1' as unknown as ToolCallId,
      rootCallId: 'root-1' as unknown as ToolCallId,
      name: 'run_code',
      arguments: {},
      signal,
      token: Symbol('root') as unknown as ToolExecutionToken,
      agent: {
        id: 'agent-1',
        session,
      } as never,
      deferContext: () => {},
      concludeTurn: () => {},
    },
    log: () => {},
    ...overrides,
  })
  return { dispatcher, appends, ctx, session }
}

function sleepingTool(name: string, ms: number): ToolDefinition {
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
      await delay(ms)
      return { ok: true }
    },
  })
}

function textTool(): ToolDefinition {
  return defineTool({
    name: 'echo',
    description: 'Echo the text back.',
    parameters: { text: { type: 'string', required: true } },
    isConcurrencySafe: () => true,
    output: {
      schema: { type: 'object', additionalProperties: false, properties: { text: { type: 'string', required: true } } },
      render: (_args, value) => [{ type: 'text', text: value.text }],
    },
    execute: async args => ({ text: args.text }),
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

function serialTool(name: string): ToolDefinition {
  return defineTool({
    name,
    description: 'Runs one call at a time and never settles.',
    parameters: {},
    isConcurrencySafe: () => false,
    output: {
      schema: { type: 'object', additionalProperties: false, properties: { ok: { type: 'boolean', required: true } } },
      render: () => [{ type: 'text', text: 'ok' }],
    },
    execute: (): Promise<{ ok: boolean }> => new Promise(() => {}),
  })
}

function countingTool(name: string, onExecute: () => void): ToolDefinition {
  return defineTool({
    name,
    description: 'Counts every time its body runs.',
    parameters: {},
    isConcurrencySafe: () => true,
    output: {
      schema: { type: 'object', additionalProperties: false, properties: { ok: { type: 'boolean', required: true } } },
      render: () => [{ type: 'text', text: 'ok' }],
    },
    execute: async () => {
      onExecute()
      return { ok: true }
    },
  })
}

function imageTool(name: string, attachmentId: string): ToolDefinition {
  return defineTool({
    name,
    description: 'Renders one image.',
    parameters: {},
    isConcurrencySafe: () => true,
    output: {
      schema: { type: 'object', additionalProperties: false, properties: { ok: { type: 'boolean', required: true } } },
      render: (): ContentBlock[] => [
        { type: 'text', text: 'image' },
        {
          type: 'image',
          attachment: { attachmentId, mediaType: 'image/png', bytes: 12, width: 4, height: 3 },
        } as unknown as ContentBlock,
      ],
    },
    execute: async () => ({ ok: true }),
  })
}

function failedImageTool(name: string): ToolDefinition {
  return defineTool({
    name,
    description: 'Fails before its image can be attached.',
    parameters: {},
    isConcurrencySafe: () => true,
    output: {
      schema: { type: 'object', additionalProperties: false, properties: { ok: { type: 'boolean', required: true } } },
      render: (): ContentBlock[] => [{ type: 'image', attachment: { attachmentId: 'unused', mediaType: 'image/png', bytes: 1, width: 1, height: 1 } } as unknown as ContentBlock],
    },
    execute: async () => {
      throw new Error('cannot render the image')
    },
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

function pipelineWhosePrepareThrows(error: Error): ToolExecutionPipeline {
  return {
    executionMode: () => ({ kind: 'parallel' }),
    prepare: async () => {
      throw error
    },
    dispatch: async () => {
      throw new Error('a failed preparation never dispatches')
    },
    complete: async () => {
      throw new Error('a failed preparation never completes')
    },
  } as unknown as ToolExecutionPipeline
}

describe('toolFailureCode', () => {
  it('maps every harness failure identity onto the stable code set', () => {
    assert.deepEqual(TOOL_FAILURE_CODES, ['UNKNOWN_TOOL', 'TOOL_ARGS', 'APPROVAL_REJECTED', 'TOOL_TIMEOUT', 'TOOL_FAILURE'])
    assert.equal(toolFailureCode({ name: 'ToolNotFoundError', code: 'UNKNOWN_TOOL' }), 'UNKNOWN_TOOL')
    assert.equal(toolFailureCode({ name: 'ToolArgsError', code: 'INVALID_ARGS' }), 'TOOL_ARGS')
    assert.equal(toolFailureCode({ name: 'ApprovalError', code: 'APPROVAL_REJECTED' }), 'APPROVAL_REJECTED')
    assert.equal(toolFailureCode({ name: 'ApprovalError', code: 'APPROVAL_CANCELLED' }), 'APPROVAL_REJECTED')
    assert.equal(toolFailureCode({ name: 'ApprovalError', code: 'APPROVAL_UNAVAILABLE' }), 'APPROVAL_REJECTED')
    assert.equal(toolFailureCode({ name: 'SandboxEscalationError', code: 'SANDBOX_ESCALATION_REJECTED' }), 'APPROVAL_REJECTED')
    assert.equal(toolFailureCode({ name: 'ToolTimeoutError', code: 'TOOL_TIMEOUT' }), 'TOOL_TIMEOUT')
    assert.equal(toolFailureCode({ name: 'AbortError', code: 'ABORTED' }), 'TOOL_FAILURE')
  })

  it('derives the code from the error name when no code is recorded', () => {
    assert.equal(toolFailureCode({ name: 'ToolNotFoundError' }), 'UNKNOWN_TOOL')
    assert.equal(toolFailureCode({ name: 'ToolArgsError' }), 'TOOL_ARGS')
    assert.equal(toolFailureCode({ name: 'SandboxEscalationError' }), 'APPROVAL_REJECTED')
    assert.equal(toolFailureCode({ name: 'ToolTimeoutError' }), 'TOOL_TIMEOUT')
  })

  it('falls back to TOOL_FAILURE for an unclassified failure', () => {
    assert.equal(toolFailureCode({}), 'TOOL_FAILURE')
    assert.equal(toolFailureCode({ name: 'TypeError', code: 'WEIRD' }), 'TOOL_FAILURE')
  })
})

describe('resolveSubCallDeadline', () => {
  it('defaults to a bounded budget when nothing is configured', () => {
    assert.equal(resolveSubCallDeadline(undefined, 120_000), DEFAULT_SUB_CALL_TIMEOUT_MS)
    assert.equal(resolveSubCallDeadline(0, 120_000), DEFAULT_SUB_CALL_TIMEOUT_MS)
    assert.equal(resolveSubCallDeadline(Number.NaN, 120_000), DEFAULT_SUB_CALL_TIMEOUT_MS)
  })

  it('never lets a subcall outlive the program budget', () => {
    assert.equal(resolveSubCallDeadline(120_000, 30_000), 30_000)
    assert.equal(resolveSubCallDeadline(15_000, 60_000), 15_000)
  })

  it('keeps the configured budget when the program has no deadline', () => {
    assert.equal(resolveSubCallDeadline(15_000, null), 15_000)
    assert.equal(resolveSubCallDeadline(undefined, null), DEFAULT_SUB_CALL_TIMEOUT_MS)
  })

  it('honours an explicit opt-out', () => {
    assert.equal(resolveSubCallDeadline(null, 120_000), null)
  })
})

describe('NestedDispatcher failures', () => {
  it('rejects an unregistered tool with UNKNOWN_TOOL', async () => {
    const harness = await harnessFor([])
    await assert.rejects(harness.dispatcher.binding('missing')({}), (error: unknown) => {
      assert.ok(error instanceof ToolCallFailure)
      assert.equal(error.code, 'UNKNOWN_TOOL')
      assert.equal(error.toolName, 'missing')
      assert.equal(error.message, '[UNKNOWN_TOOL] missing: unknown tool "missing"')
      return true
    })
    await drain(harness)
  })

  it('rejects invalid arguments with TOOL_ARGS', async () => {
    const harness = await harnessFor([textTool()])
    await assert.rejects(harness.dispatcher.binding('echo')({}), (error: unknown) => {
      assert.ok(error instanceof ToolCallFailure)
      assert.equal(error.code, 'TOOL_ARGS')
      assert.match(error.message, /^\[TOOL_ARGS\] echo: invalid arguments: /u)
      return true
    })
    await drain(harness)
  })

  it('rejects non-JSON arguments with a named TOOL_ARGS failure before dispatch', async () => {
    const harness = await harnessFor([textTool()])
    await assert.rejects(harness.dispatcher.binding('echo')({ text: undefined }), (error: unknown) => {
      assert.ok(error instanceof ToolCallFailure)
      assert.equal(error.code, 'TOOL_ARGS')
      assert.equal(error.toolName, 'echo')
      assert.equal(error.message, '[TOOL_ARGS] echo: tool arguments must be lossless JSON: "text" is undefined')
      return true
    })
    await assert.rejects(harness.dispatcher.binding('echo')({ text: Number.NaN }), (error: unknown) => {
      assert.ok(error instanceof ToolCallFailure)
      assert.equal(error.code, 'TOOL_ARGS')
      assert.equal(error.toolName, 'echo')
      assert.equal(error.message, '[TOOL_ARGS] echo: tool arguments must be lossless JSON: non-finite number')
      return true
    })
    assert.deepEqual(harness.appends, [], 'an unsubmittable call never reaches the transcript')
    assert.deepEqual(harness.dispatcher.abandonedCalls(), [])
    await drain(harness)
  })

  it('records a preparation failure once and never reports it as abandoned', async () => {
    const harness = await harnessFor([textTool()], { pipeline: pipelineWhosePrepareThrows(new Error('pre-execute guard failed')) })
    await assert.rejects(harness.dispatcher.binding('echo')({ text: 'hi' }), (error: unknown) => {
      assert.ok(error instanceof ToolCallFailure)
      assert.equal(error.code, 'TOOL_FAILURE')
      assert.equal(error.message, '[TOOL_FAILURE] echo: pre-execute guard failed')
      return true
    })
    await drain(harness)
    assert.deepEqual(
      harness.appends.map(record => record.type),
      ['tool/ptc-dispatch-start', 'tool/ptc-dispatch'],
      'a call whose preparation threw settles with exactly one completion record',
    )
    const data = harness.appends[1]?.data as { name: string; isError: boolean; content: unknown; error: unknown }
    assert.equal(data.name, 'echo')
    assert.equal(data.isError, true)
    assert.match(JSON.stringify(data.content), /\[TOOL_FAILURE\] echo: pre-execute guard failed/u, 'the record carries the same text the program receives')
    assert.deepEqual(data.error, { name: 'ToolCallFailure', code: 'TOOL_FAILURE' })
    assert.deepEqual(harness.dispatcher.abandonedCalls(), [], 'a failed call is never reported as still running')
  })
})

describe('NestedDispatcher deadlines', () => {
  it('rejects a stalled call with a named TOOL_TIMEOUT before the tool returns', async () => {
    const harness = await harnessFor([sleepingTool('slow', 150)], { subCallTimeoutMs: 20 })
    const started = Date.now()
    await assert.rejects(harness.dispatcher.binding('slow')({}), (error: unknown) => {
      assert.ok(error instanceof ToolCallFailure)
      assert.equal(error.code, 'TOOL_TIMEOUT')
      assert.equal(error.toolName, 'slow')
      assert.equal(error.message, '[TOOL_TIMEOUT] slow: exceeded 20ms')
      return true
    })
    assert.ok(Date.now() - started < 150, 'the deadline rejects before the tool settles')
    await drain(harness)
    assert.deepEqual(harness.dispatcher.stalledCalls(), ['slow exceeded 20ms'])
  })

  it('reports no stall when every call settles inside its budget', async () => {
    const harness = await harnessFor([sleepingTool('quick', 5)], { subCallTimeoutMs: 2_000 })
    assert.deepEqual(await harness.dispatcher.binding('quick')({}), { ok: true })
    await drain(harness)
    assert.deepEqual(harness.dispatcher.stalledCalls(), [])
  })
})

describe('NestedDispatcher settle order', () => {
  it('resolves in settle order while the durable log stays in submission order', async () => {
    const harness = await harnessFor([sleepingTool('slow', 120), sleepingTool('quick', 5)])
    const settled: string[] = []
    const slow = harness.dispatcher.binding('slow')({}).then(() => {
      settled.push('slow')
    })
    const quick = harness.dispatcher.binding('quick')({}).then(() => {
      settled.push('quick')
    })
    await Promise.all([slow, quick])
    await drain(harness)
    assert.deepEqual(settled, ['quick', 'slow'], 'each call resolves when it settles')
    const logged = harness.appends
      .filter(record => record.type === 'tool/ptc-dispatch')
      .map(record => (record.data as { name: string }).name)
    assert.deepEqual(logged, ['slow', 'quick'], 'the durable log keeps submission order')
  })
})

describe('resolveDrainGraceMs', () => {
  it('never exceeds the grace ceiling', () => {
    assert.equal(resolveDrainGraceMs(undefined, 0), DRAIN_GRACE_MS)
    assert.equal(resolveDrainGraceMs(60_000, 0), DRAIN_GRACE_MS)
  })

  it('shrinks to the remaining program budget', () => {
    assert.equal(resolveDrainGraceMs(1_000, 900), 100)
    assert.equal(resolveDrainGraceMs(1_000, 1_000), 0)
    assert.equal(resolveDrainGraceMs(1_000, 5_000), 0)
  })
})

describe('NestedDispatcher drain bounds', () => {
  it('returns at the deadline plus grace when a tool ignores its signal', async () => {
    const harness = await harnessFor([stuckTool()], { subCallTimeoutMs: 20 })
    await holdLoopOpen(assert.rejects(harness.dispatcher.binding('stuck')({}), (error: unknown) => {
      assert.ok(error instanceof ToolCallFailure)
      assert.equal(error.message, '[TOOL_TIMEOUT] stuck: exceeded 20ms')
      return true
    }))
    const started = Date.now()
    await drain(harness)
    const waited = Date.now() - started
    assert.ok(waited < DRAIN_GRACE_MS + 400, `drain returned after ${waited}ms, inside the grace window`)
    assert.deepEqual(harness.dispatcher.stalledCalls(), ['stuck exceeded 20ms'])
    assert.deepEqual(harness.dispatcher.abandonedCalls(), ['stuck'])
  })

  it('abandons a call that is still running when the program finishes', async () => {
    const harness = await harnessFor([stuckTool()], { subCallTimeoutMs: null })
    const pending = harness.dispatcher.binding('stuck')({}).catch((error: unknown) => error)
    await delay(20)
    const started = Date.now()
    await drain(harness)
    const waited = Date.now() - started
    assert.ok(waited < DRAIN_GRACE_MS + 400, `drain returned after ${waited}ms, inside the grace window`)
    const abandoned = await pending
    assert.ok(abandoned instanceof ToolCallFailure)
    assert.equal(abandoned.message, '[TOOL_FAILURE] stuck: was still running when the program ended')
    assert.deepEqual(harness.dispatcher.abandonedCalls(), ['stuck'])
    const records = harness.appends.filter(record => record.type === 'tool/ptc-dispatch')
    assert.equal(records.length, 1, 'the abandoned call keeps exactly one dispatch record')
    const data = records[0]?.data as { name: string; isError: boolean; content: unknown }
    assert.equal(data.name, 'stuck')
    assert.equal(data.isError, true)
    assert.match(JSON.stringify(data.content), /stuck was still running when the program ended/u)
  })

  it('writes no dispatch record after the program ends', async () => {
    const harness = await harnessFor([stuckTool()], { subCallTimeoutMs: null })
    const pending = harness.dispatcher.binding('stuck')({}).catch((error: unknown) => error)
    await delay(20)
    await drain(harness)
    const recorded = harness.appends.length
    await delay(60)
    assert.equal(harness.appends.length, recorded, 'a late settlement never appends after the program ends')
    await pending
  })

  it('records a call still running when the program window expires', async () => {
    const harness = await harnessFor([stuckTool()], { subCallTimeoutMs: null, programTimeoutMs: 40 })
    void harness.dispatcher.binding('stuck')({}).catch(() => {})
    await delay(120)
    const records = harness.appends.filter(record => record.type === 'tool/ptc-dispatch')
    assert.equal(records.length, 1, 'the record exists once the program window expires')
    assert.equal((records[0]?.data as { isError: boolean }).isError, true)
    assert.deepEqual(harness.dispatcher.abandonedCalls(), ['stuck'])
    const started = Date.now()
    await drain(harness)
    assert.ok(Date.now() - started < DRAIN_GRACE_MS, 'an expired program window leaves no grace to spend')
  })

  it('records a call the parent aborted before the program ends', async () => {
    const controller = new AbortController()
    const harness = await harnessFor([sleepingTool('slow', 120)], { subCallTimeoutMs: null }, controller.signal)
    const outcome = harness.dispatcher.binding('slow')({}).then(
      () => 'resolved',
      (error: unknown) => error,
    )
    await delay(20)
    controller.abort()
    const records = harness.appends.filter(record => record.type === 'tool/ptc-dispatch')
    assert.equal(records.length, 1, 'the record exists as soon as the parent aborts')
    assert.equal((records[0]?.data as { isError: boolean }).isError, true)
    assert.deepEqual(harness.dispatcher.abandonedCalls(), ['slow'])
    const settled = await outcome
    assert.ok(settled instanceof ToolCallFailure, 'the program still receives the pipeline outcome, not a synthetic one')
    assert.match(settled.message, /aborted/iu)
    await assert.rejects(harness.dispatcher.binding('slow')({}), /no further tool calls are accepted/u)
    await drain(harness)
    assert.equal(harness.appends.filter(record => record.type === 'tool/ptc-dispatch').length, 1, 'the settlement never appends a second record')
  })
})

describe('NestedDispatcher abandoned records', () => {
  it('records calls that were queued but never started when the program ends', async () => {
    const harness = await harnessFor([serialTool('a'), serialTool('b'), serialTool('c')], { subCallTimeoutMs: null })
    void harness.dispatcher.binding('a')({}).catch(() => {})
    void harness.dispatcher.binding('b')({}).catch(() => {})
    void harness.dispatcher.binding('c')({}).catch(() => {})
    await delay(10)
    await drain(harness)
    const starts = harness.appends.filter(record => record.type === 'tool/ptc-dispatch-start')
    assert.deepEqual(starts.map(record => (record.data as { name: string }).name), ['a'], 'only the first serial call ever started')
    const records = harness.appends.filter(record => record.type === 'tool/ptc-dispatch')
    assert.deepEqual(records.map(record => (record.data as { name: string }).name).sort(), ['a', 'b', 'c'], 'every submitted call keeps exactly one record')
    assert.deepEqual([...harness.dispatcher.abandonedCalls()].sort(), ['a', 'b', 'c'], 'the program failure text can name every abandoned call')
    for (const record of records) {
      const data = record.data as { name: string; isError: boolean; content: unknown }
      assert.equal(data.isError, true)
      const detail = data.name === 'a' ? 'was still running when the program ended' : 'was abandoned: the program finished before this call started'
      assert.match(JSON.stringify(data.content), new RegExp(`${data.name} ${detail}`, 'u'), 'the record text tells an abandoned call from a failed one')
    }
  })

  it('joins a claimed record write before the drain returns', async () => {
    const harness = await harnessFor([sleepingTool('quick', 5)], { subCallTimeoutMs: null })
    wrapWaterfall(harness.ctx, 'tools/ptc-dispatch-log', 600)
    const started = Date.now()
    assert.deepEqual(await harness.dispatcher.binding('quick')({}), { ok: true })
    await delay(10)
    await drain(harness)
    const waited = Date.now() - started
    assert.equal(harness.appends.filter(record => record.type === 'tool/ptc-dispatch').length, 1, 'the settled call keeps its record')
    assert.ok(waited < 500, `drain returned after ${waited}ms instead of waiting for the 600ms listener`)
    await delay(400)
    assert.equal(harness.appends.filter(record => record.type === 'tool/ptc-dispatch').length, 1, 'nothing appends after the drain returns')
  })

  it('resolves the drain immediately when every call is already recorded after an abort', async () => {
    const controller = new AbortController()
    const harness = await harnessFor([stuckTool()], { subCallTimeoutMs: null }, controller.signal)
    void harness.dispatcher.binding('stuck')({}).catch(() => {})
    await delay(20)
    controller.abort()
    const started = Date.now()
    await drain(harness)
    const waited = Date.now() - started
    assert.ok(waited < DRAIN_GRACE_MS / 2, `drain returned after ${waited}ms without spending the grace`)
    assert.equal(harness.appends.filter(record => record.type === 'tool/ptc-dispatch').length, 1)
  })

  it('does not launch a call whose preparation outlives the drain', async () => {
    let executions = 0
    const harness = await harnessFor([countingTool('mutating', () => {
      executions += 1
    })], { subCallTimeoutMs: null })
    wrapWaterfall(harness.ctx, 'tools/pre-execute', 400)
    void harness.dispatcher.binding('mutating')({}).catch(() => {})
    await delay(10)
    await drain(harness)
    assert.equal(executions, 0, 'the abandoned call never enters its body')
    const records = harness.appends.filter(record => record.type === 'tool/ptc-dispatch')
    assert.equal(records.length, 1)
    assert.equal((records[0]?.data as { isError: boolean }).isError, true)
    assert.deepEqual([...harness.dispatcher.abandonedCalls()], ['mutating'])
    await delay(450)
    assert.equal(executions, 0, 'preparation completing after the drain still does not launch the body')
    assert.equal(harness.appends.filter(record => record.type === 'tool/ptc-dispatch').length, 1, 'the late preparation adds no second record')
  })
})

describe('NestedDispatcher image retention', () => {
  it('retains one deduplicated image from successful nested results', async () => {
    const harness = await harnessFor([imageTool('shot', 'first'), failedImageTool('broken')])
    assert.deepEqual(await harness.dispatcher.binding('shot')({}), { ok: true })
    assert.deepEqual(await harness.dispatcher.binding('shot')({}), { ok: true })
    await assert.rejects(harness.dispatcher.binding('broken')({}), /cannot render/u)
    assert.deepEqual(harness.dispatcher.imageRefs().map(image => image.attachmentId), ['first'])
    await drain(harness)
  })

  it('keeps first appearance order across distinct attachments', async () => {
    const harness = await harnessFor([imageTool('shot', 'second'), imageTool('other', 'first')])
    await harness.dispatcher.binding('other')({})
    await harness.dispatcher.binding('shot')({})
    assert.deepEqual(harness.dispatcher.imageRefs().map(image => image.attachmentId), ['first', 'second'])
    await drain(harness)
  })
})

describe('NestedDispatcher caught failures', () => {
  it('records a pre-dispatch argument rejection the program can catch', async () => {
    const harness = await harnessFor([textTool()], { subCallTimeoutMs: null })
    await assert.rejects(harness.dispatcher.binding('echo')({ text: undefined }), /lossless JSON/u)
    assert.deepEqual(harness.dispatcher.caughtFailures(), [{ name: 'echo', code: 'TOOL_ARGS' }])
    await drain(harness)
  })

  it('records a nested failure the program survives', async () => {
    const harness = await harnessFor([failingTool('read')], { subCallTimeoutMs: null })
    await assert.rejects(harness.dispatcher.binding('read')({}), /boom/u)
    assert.deepEqual(harness.dispatcher.caughtFailures(), [{ name: 'read', code: 'TOOL_FAILURE' }])
    await drain(harness)
  })

  it('records a timeout the program survives', async () => {
    const harness = await harnessFor([sleepingTool('slow', 100)], { subCallTimeoutMs: 10 })
    await assert.rejects(harness.dispatcher.binding('slow')({}), (error: unknown) => error instanceof ToolCallFailure && error.code === 'TOOL_TIMEOUT')
    assert.deepEqual(harness.dispatcher.caughtFailures(), [{ name: 'slow', code: 'TOOL_TIMEOUT' }])
    await drain(harness)
  })

  it('does not record a settlement that happens after the program has finished', async () => {
    const harness = await harnessFor([sleepingTool('slow', 50)], { subCallTimeoutMs: 5 })
    const pending = harness.dispatcher.binding('slow')({}).catch((error: unknown) => error)
    harness.dispatcher.noteProgramFinished()
    const failure = await pending
    assert.ok(failure instanceof ToolCallFailure)
    assert.deepEqual(harness.dispatcher.caughtFailures(), [])
    await drain(harness)
  })
})

describe('NestedDispatcher interactive deadlines', () => {
  it('lets human interaction tools outlive the per-call deadline while wait_agent still expires', async () => {
    const harness = await harnessFor(
      [sleepingTool('ask_user_question', 40), sleepingTool('exit_plan_mode', 40), sleepingTool('wait_agent', 40)],
      { subCallTimeoutMs: 10 },
    )
    assert.deepEqual(await harness.dispatcher.binding('ask_user_question')({}), { ok: true })
    assert.deepEqual(await harness.dispatcher.binding('exit_plan_mode')({}), { ok: true })
    await assert.rejects(harness.dispatcher.binding('wait_agent')({}), (error: unknown) => error instanceof ToolCallFailure && error.code === 'TOOL_TIMEOUT')
    await drain(harness)
  })
})

describe('NestedDispatcher record durability', () => {
  it('keeps one record when the durable payload is rejected as unserializable', async () => {
    const harness = await harnessFor([textTool()])
    const accept = harness.session.append
    harness.session.append = (type: string, data: unknown) => {
      if (type === 'tool/ptc-dispatch' && 'arguments' in (data as Record<string, unknown>)) throw new TypeError('BigInt value is not JSON-serializable')
      accept(type, data)
    }
    assert.deepEqual(await harness.dispatcher.binding('echo')({ text: 'hi' }), { text: 'hi' })
    await drain(harness)
    const records = harness.appends.filter(record => record.type === 'tool/ptc-dispatch')
    assert.equal(records.length, 1, 'a rejected payload never drops the record')
    const data = records[0]?.data as { name: string; isError: boolean; arguments?: unknown; content: unknown }
    assert.equal(data.name, 'echo')
    assert.equal(data.isError, false)
    assert.equal('arguments' in data, false, 'the fallback payload carries only the fields that cannot fail')
    assert.match(JSON.stringify(data.content), /the durable copy of this call could not be serialized/u)
  })
})
