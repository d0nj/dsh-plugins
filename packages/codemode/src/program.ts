import type { Context } from '@deepseek-ai/cordis'
import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools'
import type { ToolExecutionPipeline } from '@deepseek-ai/dsh-tools/pipeline'

import { refuseAmbientAccess } from './ambient.js'
import { buildCatalog, describeCatalogEntry, searchCatalog } from './catalog.js'
import type { CatalogEntry, CatalogTool } from './catalog.js'
import type { PluginConfig } from './config.js'
import { NestedDispatcher, resolveSubCallDeadline } from './dispatch.js'
import { AttemptBudget } from './limits.js'
import { readSandboxPolicy, readWorkingDirectory } from './ptc.js'
import type { PtcBindingFunction, PtcBindingNamespace, PtcJsonValue, PtcRunFailure, PtcRunRequest, PtcRunResult, PtcRunSandbox, PtcRuntimePort } from './ptc.js'
import { capImages, redactRuntimeFrames, renderJsonValue, spillTruncatedText } from './results.js'
import type { RunCodeFailure, RunCodeImage } from './results.js'

export interface ProgramDeps {
  readonly ctx: Context
  readonly config: PluginConfig
  readonly runtime: PtcRuntimePort
  readonly pipeline: ToolExecutionPipeline
  readonly log: (message: string) => void
  readonly subCallTimeoutMs?: number | null
}

export interface RunCodeArgs {
  readonly code: string
  readonly description: string
  readonly timeoutMs?: number
}

export interface RunCodeOutput {
  readonly logs: string[]
  readonly result?: PtcJsonValue
  readonly sandbox?: PtcRunSandbox
  readonly images?: RunCodeImage[]
  readonly imagesWithheld?: number
  readonly failures?: RunCodeFailure[]
  readonly logSpill?: string
  readonly resultSpill?: string
}

export async function runProgram(deps: ProgramDeps, args: RunCodeArgs, exec: ToolRunContext): Promise<RunCodeOutput> {
  if (args.code.length > deps.config.maxProgramChars) {
    throw new Error(`program is ${args.code.length} characters, over the ${deps.config.maxProgramChars}-character limit`)
  }
  const definitions = deps.ctx.tools.definitions(exec.agent, exec.toolSet)
  const entries = buildCatalog(definitions.map(toCatalogTool), {
    pinned: deps.config.pinned,
    direct: deps.config.direct,
    exclude: deps.config.exclude,
  })
  refuseAmbientAccess(args.code, { bound: entries.map(entry => entry.name), allow: deps.config.allowAmbientAccess })
  const cwd = await resolveCwd(deps.ctx, exec)
  const sandboxPolicy = resolveSandboxPolicy(deps.ctx, exec)
  const request: PtcRunRequest = {
    program: args.code,
    bindings: [],
    signal: exec.signal,
    timeoutMs: args.timeoutMs ?? deps.config.timeoutMs,
    ...(cwd === undefined ? {} : { cwd }),
    ...(sandboxPolicy === undefined ? {} : { sandboxPolicy }),
    ...(exec.agent === undefined ? {} : { stateOwner: exec.agent }),
  }
  let spec
  try {
    spec = deps.runtime.resolve(request)
  } catch (error) {
    throw new Error(`code run could not start: ${messageOf(error)}`)
  }
  const dispatcher = new NestedDispatcher({
    ctx: deps.ctx,
    pipeline: deps.pipeline,
    budget: new AttemptBudget(deps.config.maxSubCallsPerMinute, spec.timeoutMs),
    maxParallel: deps.config.maxParallelSubCalls,
    subCallTimeoutMs: resolveSubCallDeadline(deps.subCallTimeoutMs, spec.timeoutMs),
    programTimeoutMs: spec.timeoutMs,
    parent: exec,
    log: deps.log,
  })
  const functions = Object.create(null) as Record<string, PtcBindingFunction>
  for (const entry of entries) functions[entry.name] = dispatcher.binding(entry.name)
  const bindings: PtcBindingNamespace[] = [
    { global: 'tools', functions, errorClass: { name: 'ToolCallError', memberNameProperty: 'toolName' } },
    { global: 'catalog', functions: catalogBindings(entries) },
  ]
  let result: PtcRunResult
  try {
    result = await deps.runtime.run({ ...spec, bindings })
    dispatcher.noteProgramFinished()
  } finally {
    await dispatcher.drain()
  }
  return await shapeOutput(result, {
    stalls: dispatcher.stalledCalls(),
    abandoned: dispatcher.abandonedCalls(),
    images: dispatcher.imageRefs(),
    failures: dispatcher.caughtFailures(),
  }, deps.config.maxResultChars)
}

interface NestedOutcome {
  readonly stalls: readonly string[]
  readonly abandoned: readonly string[]
  readonly images: readonly RunCodeImage[]
  readonly failures: readonly RunCodeFailure[]
}

function catalogBindings(entries: readonly CatalogEntry[]): Record<string, PtcBindingFunction> {
  return {
    async search(rawArguments: unknown): Promise<PtcJsonValue> {
      const args = asRecord(rawArguments)
      const query = typeof args.query === 'string' ? args.query : ''
      const requested = typeof args.limit === 'number' && Number.isFinite(args.limit) ? Math.trunc(args.limit) : 8
      const limit = Math.max(1, Math.min(20, requested))
      return searchCatalog(entries, query, limit) as unknown as PtcJsonValue
    },
    async describe(rawArguments: unknown): Promise<PtcJsonValue> {
      const args = asRecord(rawArguments)
      const name = typeof args.name === 'string' ? args.name : ''
      const detail = describeCatalogEntry(entries, name)
      if (detail === undefined) throw new Error(`no tool named "${name}" is bound to this program`)
      return { name, detail }
    },
  }
}

async function resolveCwd(ctx: Context, exec: ToolRunContext): Promise<string | undefined> {
  const agent = exec.agent
  if (agent === undefined) return undefined
  const directory = readWorkingDirectory(ctx)
  if (directory === undefined) return undefined
  try {
    return await directory.ensure(agent, exec.signal)
  } catch {
    return undefined
  }
}

function resolveSandboxPolicy(ctx: Context, exec: ToolRunContext) {
  const policy = readSandboxPolicy(ctx)
  if (policy === undefined) return undefined
  const session = (exec.agent as unknown as { session?: unknown } | undefined)?.session
  try {
    return policy.resolve(session === undefined ? {} : { session })
  } catch {
    return undefined
  }
}

async function shapeOutput(result: PtcRunResult, nested: NestedOutcome, maxResultChars: number): Promise<RunCodeOutput> {
  if (result.error !== undefined) {
    const logs = result.logs.map(redactRuntimeFrames)
    const logSpill = await spillTruncatedText(logs.join('\n'), maxResultChars, 'logs')
    throw new Error(formatProgramFailure({
      failure: result.error,
      logs,
      stalls: nested.stalls,
      abandoned: nested.abandoned,
      ...(result.sandbox === undefined ? {} : { sandbox: result.sandbox }),
      ...(logSpill === undefined ? {} : { logSpill }),
    }, maxResultChars))
  }
  const logs = result.logs.map(redactRuntimeFrames)
  const images = capImages(nested.images)
  const resultText = result.value === undefined ? undefined : redactRuntimeFrames(renderJsonValue(result.value))
  const logSpill = await spillTruncatedText(logs.join('\n'), maxResultChars, 'logs')
  const resultSpill = resultText === undefined ? undefined : await spillTruncatedText(resultText, maxResultChars, 'result')
  return {
    logs,
    ...(result.value === undefined ? {} : { result: result.value }),
    ...(result.sandbox === undefined ? {} : { sandbox: result.sandbox }),
    ...(images.images.length === 0 ? {} : { images: images.images }),
    ...(images.withheld === 0 ? {} : { imagesWithheld: images.withheld }),
    ...(nested.failures.length === 0 ? {} : { failures: [...nested.failures] }),
    ...(logSpill === undefined ? {} : { logSpill }),
    ...(resultSpill === undefined ? {} : { resultSpill }),
  }
}

export interface ProgramFailureReport {
  readonly failure: PtcRunFailure
  readonly logs: readonly string[]
  readonly stalls: readonly string[]
  readonly abandoned: readonly string[]
  readonly sandbox?: PtcRunSandbox
  readonly logSpill?: string
}

export function formatProgramFailure(report: ProgramFailureReport, maxResultChars: number): string {
  const parts = [`code run failed (${report.failure.kind}): ${redactRuntimeFrames(report.failure.message)}`]
  if (report.stalls.length > 0) parts.push(`Nested calls stalled: ${report.stalls.join(', ')}.`)
  if (report.abandoned.length > 0) parts.push(`Nested calls still running when the program ended: ${report.abandoned.join(', ')}.`)
  if (report.logs.length > 0) {
    const output = elideLogs(report.logs.map(redactRuntimeFrames), maxResultChars)
    parts.push(`Captured output:\n${output}${report.logSpill === undefined ? '' : `\nFull output: ${report.logSpill}`}`)
  }
  if (report.sandbox !== undefined) parts.push(`File sandbox: ${describeSandbox(report.sandbox)}.`)
  return parts.join('\n')
}

export function elideLogs(logs: readonly string[], limit: number): string {
  const joined = logs.join('\n')
  if (limit <= 0 || joined.length <= limit) return joined
  const lines = joined.split('\n')
  const marker = (omitted: number): string => `… (${omitted} of ${lines.length} log lines omitted) …`
  const room = Math.max(0, limit - marker(lines.length).length)
  const head = takeLines(lines, Math.ceil(room * 0.7))
  const headChars = head.reduce((total, line) => total + line.length + 1, 0)
  const tail = takeLines([...lines].reverse(), room - headChars)
  const omitted = lines.length - head.length - tail.length
  return [...head, marker(omitted), ...tail.reverse()].join('\n')
}

function takeLines(lines: readonly string[], limit: number): string[] {
  const taken: string[] = []
  let used = 0
  for (const line of lines) {
    if (used + line.length + 1 > limit) break
    taken.push(line)
    used += line.length + 1
  }
  return taken
}

export function describeSandbox(sandbox: PtcRunSandbox): string {
  const enforcement = sandbox.enforcement === undefined ? '' : `; enforcement: ${sandbox.enforcement}`
  const denied = sandbox.denied ? '; operation denied' : ''
  return `${sandbox.mode}${enforcement}${denied}`
}

export function toCatalogTool(definition: ToolDefinition): CatalogTool {
  return {
    name: definition.name,
    description: definition.description,
    parameters: definition.parameters,
    output: definition.output.schema,
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
