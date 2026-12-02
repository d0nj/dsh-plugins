import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { Context } from '@deepseek-ai/cordis'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolsService, { RUN_CODE_NAME } from '@deepseek-ai/dsh-tools'
import { ToolExecutionPipeline } from '@deepseek-ai/dsh-tools/pipeline'

import { Config, programConfig, resolveSettings } from './config.js'
import type { PluginConfig } from './config.js'
import type { PtcProgramFormat, PtcRunRequest, PtcRunResult, PtcRunSpec, PtcRuntimePort } from './ptc.js'
import { RUN_CODE_DESCRIPTION, codeParameterDescription, createRunCodeTransport, runCodeDescription } from './transport.js'

const INSTRUCTIONS =
  'The program is the body of an async TypeScript function; only erasable syntax is accepted. Each call runs in a fresh Node process.'

class FakeRuntime implements PtcRuntimePort {
  readonly language = 'typescript'
  readonly isolation = 'fake'
  readonly executionInstructions: string
  readonly programFormat: PtcProgramFormat
  readonly retainsState?: boolean

  constructor(executionInstructions = '', programFormat: PtcProgramFormat = 'function-body', retainsState = false) {
    this.executionInstructions = executionInstructions
    this.programFormat = programFormat
    if (retainsState) this.retainsState = true
  }

  resolve(request: PtcRunRequest): PtcRunSpec {
    return { ...request, cwd: process.cwd(), timeoutMs: 120_000 }
  }

  async run(): Promise<PtcRunResult> {
    return { logs: [] }
  }
}

async function transport(runtime: PtcRuntimePort, overrides: Partial<PluginConfig> = {}) {
  const ctx = new Context()
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolsService)
  const definition = createRunCodeTransport({
    ctx,
    config: programConfig(resolveSettings(Config(overrides), { warn: () => {} })),
    runtime,
    pipeline: new ToolExecutionPipeline(ctx),
    log: () => {},
    maxResultChars: 1_000,
  })
  return { ctx, definition }
}

describe('runCodeDescription', () => {
  it('appends the runtime execution instructions verbatim when present', () => {
    const description = runCodeDescription(new FakeRuntime(INSTRUCTIONS))
    assert.equal(description, `${RUN_CODE_DESCRIPTION} ${INSTRUCTIONS}`)
    assert.match(description, /`console\.log` output comes back in `logs`/)
  })

  it('keeps the plain description when the runtime offers no instructions', () => {
    assert.equal(runCodeDescription(new FakeRuntime('')), RUN_CODE_DESCRIPTION)
    assert.equal(runCodeDescription({ language: 'typescript', isolation: 'fake', resolve: request => ({ ...request, cwd: '', timeoutMs: null }), run: async () => ({ logs: [] }) }), RUN_CODE_DESCRIPTION)
  })

  it('states the isolated process model of a runtime that does not retain state', () => {
    const description = runCodeDescription(new FakeRuntime(''))
    assert.match(description, /The program runs in an isolated Node process under the session sandbox\.$/u)
    assert.doesNotMatch(description, /persistent session/u)
  })

  it('states that a retaining runtime resumes the agent persistent session', () => {
    const description = runCodeDescription(new FakeRuntime('', 'function-body', true))
    assert.match(description, /The program resumes the agent's persistent session\.$/u)
    assert.doesNotMatch(description, /isolated Node process/u)
  })

  it('teaches catalog.search by content without claiming an index', () => {
    assert.match(RUN_CODE_DESCRIPTION, /`await catalog\.search\(\{ query \}\)`/)
    assert.match(RUN_CODE_DESCRIPTION, /it matches tool names, descriptions, argument names and argument docs/)
    assert.match(RUN_CODE_DESCRIPTION, /it reaches anything this prompt leaves out/)
    assert.doesNotMatch(RUN_CODE_DESCRIPTION, /index/)
  })
})

describe('codeParameterDescription', () => {
  it('states the program form the runtime declares', () => {
    assert.match(codeParameterDescription(new FakeRuntime('')), /^The program: the body of an async TypeScript function\./)
    assert.match(codeParameterDescription(new FakeRuntime('', 'repl')), /^The program: TypeScript REPL statements\./)
    assert.match(codeParameterDescription(new FakeRuntime('', 'script')), /^The program: TypeScript script statements\./)
  })
})

describe('createRunCodeTransport', () => {
  it('declares a parallel-safe run_code and exposes the composed description', async () => {
    const { definition } = await transport(new FakeRuntime(INSTRUCTIONS))
    assert.equal(definition.name, RUN_CODE_NAME)
    assert.equal(definition.description, `${RUN_CODE_DESCRIPTION} ${INSTRUCTIONS}`)
    assert.equal(definition.isConcurrencySafe?.({ code: 'return 1', description: 'noop' }), true)
  })

  it('is classified parallel by the pipeline that serves it', async () => {
    const { ctx, definition } = await transport(new FakeRuntime(''))
    const pipeline = new ToolExecutionPipeline(ctx, { get: name => (name === RUN_CODE_NAME ? definition : undefined) })
    const mode = pipeline.executionMode({
      callId: 'call-1' as unknown as ToolCallId,
      name: RUN_CODE_NAME,
      arguments: { code: 'return 1', description: 'noop' },
      signal: new AbortController().signal,
    })
    assert.deepEqual(mode, { kind: 'parallel' })
  })

  it('refuses to overlap programs when the runtime keeps one REPL per owner', async () => {
    const { ctx, definition } = await transport(new FakeRuntime('', 'function-body', true))
    assert.equal(definition.isConcurrencySafe?.({ code: 'return 1', description: 'noop' }), false)
    const pipeline = new ToolExecutionPipeline(ctx, { get: name => (name === RUN_CODE_NAME ? definition : undefined) })
    const mode = pipeline.executionMode({
      callId: 'call-1' as unknown as ToolCallId,
      name: RUN_CODE_NAME,
      arguments: { code: 'return 1', description: 'noop' },
      signal: new AbortController().signal,
    })
    assert.deepEqual(mode, { kind: 'exclusive' })
  })

  it('describes the console.log channel without the runtime instructions', async () => {
    const { definition } = await transport(new FakeRuntime(''))
    assert.equal(definition.description, RUN_CODE_DESCRIPTION)
    assert.match(definition.description, /`console\.log` output comes back in `logs`/)
  })

  it('keeps one catalog sentence for the all-in default and a search-mode profile', async () => {
    const allIn = await transport(new FakeRuntime(''), { preset: 'all' })
    const searchOnly = await transport(new FakeRuntime(''), { preset: 'balanced', mode: 'search' })
    assert.equal(allIn.definition.description, RUN_CODE_DESCRIPTION)
    assert.equal(searchOnly.definition.description, RUN_CODE_DESCRIPTION)
  })

  it('exposes the retaining process model on the definition', async () => {
    const { definition } = await transport(new FakeRuntime('', 'function-body', true))
    assert.match(definition.description, /The program resumes the agent's persistent session\./u)
    assert.doesNotMatch(definition.description, /isolated Node process/u)
  })
})
