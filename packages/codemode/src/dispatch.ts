import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { ContentBlock, ToolCallId } from '@deepseek-ai/dsh-llm'
import { scopeTarget } from '@deepseek-ai/dsh-scope'
import type { ToolErrorInfo, ToolExecutionInput, ToolExecutionResult, ToolFailure, ToolRunContext } from '@deepseek-ai/dsh-tools'
import type { ScheduledToolDispatch, ToolExecutionPipeline } from '@deepseek-ai/dsh-tools/pipeline'

import type { AttemptBudget } from './limits.js'
import type { PtcBindingFunction, PtcJsonValue } from './ptc.js'
import { imagesFromContent } from './results.js'
import type { RunCodeFailure, RunCodeImage } from './results.js'

export const DEFAULT_SUB_CALL_TIMEOUT_MS = 60_000

/** These block on a human, so a per-call deadline would cancel the interaction; the program budget still bounds them. */
export const HUMAN_INTERACTION_TOOLS: ReadonlySet<string> = new Set(['ask_user_question', 'exit_plan_mode'])

export const TOOL_FAILURE_CODES = ['UNKNOWN_TOOL', 'TOOL_ARGS', 'APPROVAL_REJECTED', 'TOOL_TIMEOUT', 'TOOL_FAILURE'] as const

export type ToolFailureCode = (typeof TOOL_FAILURE_CODES)[number]

const CODE_ALIASES: Readonly<Record<string, ToolFailureCode>> = {
  UNKNOWN_TOOL: 'UNKNOWN_TOOL',
  INVALID_ARGS: 'TOOL_ARGS',
  TOOL_ARGS: 'TOOL_ARGS',
  APPROVAL_REJECTED: 'APPROVAL_REJECTED',
  APPROVAL_CANCELLED: 'APPROVAL_REJECTED',
  APPROVAL_UNAVAILABLE: 'APPROVAL_REJECTED',
  SANDBOX_ESCALATION_INVALID_ARGUMENT: 'TOOL_ARGS',
  SANDBOX_ESCALATION_REJECTED: 'APPROVAL_REJECTED',
  SANDBOX_ESCALATION_CANCELLED: 'APPROVAL_REJECTED',
  SANDBOX_ESCALATION_UNAVAILABLE: 'APPROVAL_REJECTED',
  TOOL_TIMEOUT: 'TOOL_TIMEOUT',
  ABORTED: 'TOOL_FAILURE',
  ABORTED_BEFORE_DISPATCH: 'TOOL_FAILURE',
  INVALID_TOOL_OUTPUT: 'TOOL_FAILURE',
  TOOL_CONTEXT_UNAVAILABLE: 'TOOL_FAILURE',
}

const NAME_ALIASES: Readonly<Record<string, ToolFailureCode>> = {
  ToolNotFoundError: 'UNKNOWN_TOOL',
  ToolArgsError: 'TOOL_ARGS',
  ApprovalError: 'APPROVAL_REJECTED',
  SandboxEscalationError: 'APPROVAL_REJECTED',
  ToolTimeoutError: 'TOOL_TIMEOUT',
}

export interface ToolFailureIdentity {
  readonly name?: string
  readonly code?: string
}

export function toolFailureCode(identity: ToolFailureIdentity): ToolFailureCode {
  const byCode = identity.code === undefined ? undefined : CODE_ALIASES[identity.code]
  if (byCode !== undefined) return byCode
  const byName = identity.name === undefined ? undefined : NAME_ALIASES[identity.name]
  return byName ?? 'TOOL_FAILURE'
}

export function resolveSubCallDeadline(configured: number | null | undefined, programTimeoutMs: number | null): number | null {
  if (configured === null) return null
  const wanted = configured === undefined || !Number.isFinite(configured) || configured <= 0 ? DEFAULT_SUB_CALL_TIMEOUT_MS : configured
  return programTimeoutMs === null ? wanted : Math.min(wanted, programTimeoutMs)
}

function stallDescription(toolName: string, timeoutMs: number): string {
  return `${toolName} exceeded ${timeoutMs}ms`
}

export const DRAIN_GRACE_MS = 250

export function resolveDrainGraceMs(programDeadlineAt: number | undefined, now: number): number {
  if (programDeadlineAt === undefined) return DRAIN_GRACE_MS
  return Math.max(0, Math.min(DRAIN_GRACE_MS, programDeadlineAt - now))
}

export function abandonDescription(toolName: string): string {
  return `${toolName} was still running when the program ended`
}

function abandonDetail(started: boolean): string {
  return started ? 'was still running when the program ended' : 'was abandoned: the program finished before this call started'
}

function notStartedDescription(toolName: string): string {
  return `${toolName} ${abandonDetail(false)}`
}

export class ToolCallFailure extends Error {
  readonly code: ToolFailureCode
  readonly toolName: string

  constructor(code: ToolFailureCode, toolName: string, message: string) {
    super(message)
    this.name = 'ToolCallFailure'
    this.code = code
    this.toolName = toolName
  }
}

interface Deferred {
  readonly promise: Promise<PtcJsonValue>
  resolve(value: PtcJsonValue): void
  reject(error: unknown): void
}

interface ScheduledCall {
  readonly name: string
  readonly subCallId: string
  readonly durableArguments: unknown
  readonly input: ToolExecutionInput
  readonly deferred: Deferred
  started: boolean
  settled: boolean
  resolved: boolean
  recorded: boolean
  discarded: boolean
  result?: ToolExecutionResult
  failure?: unknown
  deadline: AbortSignal | undefined
  timeoutMs: number | undefined
  onDeadline: (() => void) | undefined
  mode?: 'parallel' | 'exclusive'
}

interface DispatchOutcome {
  readonly isError: boolean
  readonly content: ContentBlock[]
  readonly errorInfo?: unknown
  readonly meta?: unknown
}

export interface DispatchDeps {
  readonly ctx: Context
  readonly pipeline: ToolExecutionPipeline
  readonly budget: AttemptBudget
  readonly maxParallel: number
  readonly subCallTimeoutMs: number | null
  readonly programTimeoutMs: number | null
  readonly parent: ToolRunContext
  readonly log: (message: string) => void
}

type SessionAppender = { append(type: string, data: unknown): unknown }

export class NestedDispatcher {
  readonly #deps: DispatchDeps
  readonly #pending: ScheduledCall[] = []
  readonly #commitQueue: ScheduledCall[] = []
  readonly #calls = new Set<ScheduledCall>()
  readonly #running = new Set<ScheduledCall>()
  readonly #inFlight = new Set<Promise<void>>()
  readonly #pendingWrites = new Set<Promise<void>>()
  readonly #stalls: string[] = []
  readonly #images: RunCodeImage[] = []
  readonly #imageIds = new Set<string>()
  readonly #failures: RunCodeFailure[] = []
  readonly #abandoned = new Set<string>()
  readonly #programDeadlineAt: number | undefined
  readonly #grace: Promise<void>
  readonly #onAbort = (): void => {
    this.#closed = true
    this.#recordRunning()
  }
  #releaseGrace!: () => void
  #exclusiveActive = false
  #driving = false
  #driver: Promise<void> = Promise.resolve()
  #resolveWake: (() => void) | undefined
  #closed = false
  #detached = false
  #programFinished = false
  #windowTimer: ReturnType<typeof setTimeout> | undefined
  #graceTimer: ReturnType<typeof setTimeout> | undefined

  constructor(deps: DispatchDeps) {
    this.#deps = deps
    this.#grace = new Promise<void>(resolve => {
      this.#releaseGrace = resolve
    })
    this.#programDeadlineAt = deps.programTimeoutMs === null ? undefined : Date.now() + deps.programTimeoutMs
    deps.parent.signal.addEventListener('abort', this.#onAbort, { once: true })
    this.#windowTimer = this.#programDeadlineAt === undefined ? undefined : this.#armWindow(this.#programDeadlineAt)
  }

  #armWindow(deadlineAt: number): ReturnType<typeof setTimeout> {
    const timer = setTimeout(() => {
      this.#recordRunning()
    }, Math.max(0, deadlineAt - Date.now()))
    timer.unref()
    return timer
  }

  binding(name: string): PtcBindingFunction {
    return async (rawArguments: unknown): Promise<PtcJsonValue> => {
      const attempt = this.#deps.budget.next()
      let dispatched: PtcJsonValue
      let durable: PtcJsonValue
      try {
        dispatched = toJsonValue(rawArguments === undefined ? {} : rawArguments)
        durable = toJsonValue(dispatched)
      } catch (error) {
        this.#noteFailureName(name, 'TOOL_ARGS')
        throw namedFailure('TOOL_ARGS', name, messageOf(error))
      }
      const call: ScheduledCall = {
        name,
        subCallId: `${String(this.#deps.parent.callId)}:ptc:${attempt}`,
        durableArguments: durable,
        deferred: defer(),
        started: false,
        settled: false,
        resolved: false,
        recorded: false,
        discarded: false,
        deadline: undefined,
        timeoutMs: undefined,
        onDeadline: undefined,
        input: this.#executionInput(name, dispatched, attempt),
      }
      void call.deferred.promise.catch(() => {})
      if (this.#closed) throw namedFailure('TOOL_FAILURE', name, 'the program has already finished; no further tool calls are accepted')
      this.#pending.push(call)
      this.#calls.add(call)
      this.#notify()
      void this.#drive()
      return await call.deferred.promise
    }
  }

  stalledCalls(): readonly string[] {
    return [...this.#stalls]
  }

  abandonedCalls(): readonly string[] {
    return [...this.#abandoned]
  }

  imageRefs(): readonly RunCodeImage[] {
    return [...this.#images]
  }

  caughtFailures(): readonly RunCodeFailure[] {
    return [...this.#failures]
  }

  noteProgramFinished(): void {
    this.#programFinished = true
  }

  async drain(): Promise<void> {
    if (this.#detached) return
    this.#closed = true
    this.#notify()
    await this.#waitForDrain(this.#drive())
    await this.#detach()
  }

  #nothingToAwait(): boolean {
    return this.#calls.size === 0 && this.#pendingWrites.size === 0
  }

  async #waitForDrain(driven: Promise<void>): Promise<void> {
    const settled = driven.then(() => undefined, () => undefined)
    if (this.#nothingToAwait()) return
    const graceMs = resolveDrainGraceMs(this.#programDeadlineAt, Date.now())
    if (graceMs <= 0) {
      this.#releaseGrace()
      return
    }
    this.#armGrace(graceMs)
    await Promise.race([settled, this.#grace])
  }

  #armGrace(graceMs: number): void {
    const timer = setTimeout(() => {
      this.#releaseGrace()
    }, graceMs)
    timer.unref()
    this.#graceTimer = timer
  }

  async #detach(): Promise<void> {
    this.#detached = true
    this.#deps.parent.signal.removeEventListener('abort', this.#onAbort)
    if (this.#windowTimer !== undefined) clearTimeout(this.#windowTimer)
    this.#notify()
    for (const call of [...this.#calls]) {
      if (call.settled) await this.#record(call)
      else this.#abandon(call)
    }
    for (const call of this.#running) this.#abandoned.add(call.name)
    if (this.#pendingWrites.size > 0) await Promise.allSettled([...this.#pendingWrites])
    if (this.#graceTimer !== undefined) clearTimeout(this.#graceTimer)
    this.#releaseGrace()
  }

  #executionInput(name: string, dispatched: unknown, attempt: number): ToolExecutionInput {
    const parent = this.#deps.parent
    const agent = agentOf(parent)
    const toolSet = toolSetOf(parent)
    return {
      callId: `${String(parent.callId)}:ptc:${attempt}` as unknown as ToolCallId,
      rootCallId: parent.rootCallId,
      name,
      arguments: dispatched,
      parent: parent.token,
      signal: parent.signal,
      ...(agent === undefined ? {} : { agent }),
      ...(toolSet === undefined ? {} : { toolSet }),
    }
  }

  #notify(): void {
    const wake = this.#resolveWake
    this.#resolveWake = undefined
    wake?.()
  }

  #waitForChange(): Promise<void> {
    return new Promise<void>(resolve => {
      this.#resolveWake = resolve
    })
  }

  #capacity(mode: 'parallel' | 'exclusive'): boolean {
    if (this.#exclusiveActive) return false
    return mode === 'exclusive' ? this.#inFlight.size === 0 : this.#inFlight.size < this.#deps.maxParallel
  }

  #classify(call: ScheduledCall): 'parallel' | 'exclusive' {
    try {
      return this.#deps.pipeline.executionMode(call.input).kind
    } catch {
      return 'exclusive'
    }
  }

  #drive(): Promise<void> {
    if (this.#driving) return this.#driver
    this.#driving = true
    this.#driver = this.#runDriver()
    return this.#driver
  }

  async #runDriver(): Promise<void> {
    try {
      for (;;) {
        const signal = this.#waitForChange()
        const head = this.#commitQueue[0]
        if (head !== undefined && head.settled) {
          this.#commitQueue.shift()
          await this.#record(head)
          if (head.mode === 'exclusive') this.#exclusiveActive = false
          continue
        }
        const next = this.#pending[0]
        if (next !== undefined) {
          if (this.#closed) {
            this.#pending.shift()
            this.#abandon(next)
            continue
          }
          const mode = this.#classify(next)
          if (this.#capacity(mode)) {
            this.#pending.shift()
            next.mode = mode
            if (mode === 'exclusive') this.#exclusiveActive = true
            this.#commitQueue.push(next)
            await this.#start(next)
            continue
          }
        }
        if (this.#detached) return
        if (this.#pending.length === 0 && this.#commitQueue.length === 0 && this.#inFlight.size === 0) return
        await signal
      }
    } finally {
      this.#driving = false
    }
  }

  async #start(call: ScheduledCall): Promise<void> {
    call.started = true
    this.#running.add(call)
    this.#appendStart(call)
    const input = this.#armDeadline(call)
    try {
      const prepared = await this.#deps.pipeline.prepare(input)
      if (call.discarded || this.#detached) {
        this.#running.delete(call)
        this.#abandon(call)
        return
      }
      if (prepared.kind === 'dispatch') {
        this.#launch(call, prepared.exec, () => this.#deps.pipeline.dispatch(prepared.exec))
        return
      }
      this.#launch(call, prepared.exec, async () => ({ kind: prepared.kind, result: prepared.result }))
    } catch (error) {
      call.failure = error
      this.#running.delete(call)
      this.#settle(call)
    }
  }

  #launch(call: ScheduledCall, exec: ToolRunContext, outcome: () => Promise<ScheduledToolDispatch>): void {
    const flight = (async () => {
      try {
        call.result = await this.#deps.pipeline.complete(exec, await outcome())
      } catch (error) {
        call.failure = error
      }
      this.#settle(call)
    })()
    this.#inFlight.add(flight)
    const finished = (): void => {
      this.#inFlight.delete(flight)
      this.#running.delete(call)
      this.#noteLateSettlement(call)
      this.#notify()
    }
    flight.then(finished, finished)
  }

  #noteLateSettlement(call: ScheduledCall): void {
    if (!call.discarded) return
    this.#deps.log(`codemode: ${call.name} (${call.subCallId}) settled after the program ended; its result was discarded`)
  }

  #armDeadline(call: ScheduledCall): ToolExecutionInput {
    const timeoutMs = this.#deps.subCallTimeoutMs
    if (timeoutMs === null || HUMAN_INTERACTION_TOOLS.has(call.name)) return call.input
    const deadline = AbortSignal.timeout(timeoutMs)
    call.deadline = deadline
    call.timeoutMs = timeoutMs
    call.onDeadline = () => {
      this.#expire(call)
    }
    deadline.addEventListener('abort', call.onDeadline, { once: true })
    return { ...call.input, signal: AbortSignal.any([call.input.signal, deadline]) }
  }

  #expire(call: ScheduledCall): void {
    const timeoutMs = call.timeoutMs
    if (call.resolved || timeoutMs === undefined) return
    call.resolved = true
    this.#failWithTimeout(call, timeoutMs)
    this.#notify()
  }

  #settle(call: ScheduledCall): void {
    this.#disarmDeadline(call)
    call.settled = true
    this.#resolve(call)
    this.#notify()
  }

  #disarmDeadline(call: ScheduledCall): void {
    const { deadline, onDeadline } = call
    if (deadline === undefined || onDeadline === undefined) return
    deadline.removeEventListener('abort', onDeadline)
    call.onDeadline = undefined
  }

  #resolve(call: ScheduledCall): void {
    if (call.resolved) return
    call.resolved = true
    const timeoutMs = call.timeoutMs
    if (timeoutMs !== undefined && call.deadline?.aborted === true && !call.input.signal.aborted) {
      this.#failWithTimeout(call, timeoutMs)
      return
    }
    const result = call.result
    if (call.failure !== undefined || result === undefined) {
      const failure = failureFromSettlement(call)
      this.#noteFailure(call, failure.code)
      call.deferred.reject(failure)
      return
    }
    if (result.isError) {
      const failure = failureFromToolResult(call.name, result.error)
      this.#noteFailure(call, failure.code)
      call.deferred.reject(failure)
      return
    }
    this.#collectImages(result.content)
    call.deferred.resolve(result.value)
  }

  #noteFailure(call: ScheduledCall, code: ToolFailureCode): void {
    this.#noteFailureName(call.name, code)
  }

  #noteFailureName(name: string, code: ToolFailureCode): void {
    if (this.#programFinished) return
    this.#failures.push({ name, code })
  }

  #collectImages(content: ContentBlock[]): void {
    for (const image of imagesFromContent(content)) {
      if (this.#imageIds.has(image.attachmentId)) continue
      this.#imageIds.add(image.attachmentId)
      this.#images.push(image)
    }
  }

  #failWithTimeout(call: ScheduledCall, timeoutMs: number): void {
    const failure = timeoutFailure(call.name, timeoutMs)
    this.#noteFailure(call, failure.code)
    this.#stalls.push(stallDescription(call.name, timeoutMs))
    this.#recordOutcome(call, {
      isError: true,
      content: [{ type: 'text', text: failure.message }],
      errorInfo: timeoutErrorInfo(),
    })
    call.deferred.reject(failure)
  }

  #abandon(call: ScheduledCall): void {
    this.#disarmDeadline(call)
    call.settled = true
    if (!call.resolved) {
      call.resolved = true
      call.deferred.reject(namedFailure('TOOL_FAILURE', call.name, abandonDetail(call.started)))
    }
    this.#discard(call)
    this.#calls.delete(call)
  }

  #recordRunning(): void {
    for (const call of this.#openStarted()) this.#discard(call)
    this.#notify()
  }

  #discard(call: ScheduledCall): void {
    call.discarded = true
    this.#abandoned.add(call.name)
    this.#recordOutcome(call, abandonedOutcome(call.name, call.started))
  }

  #openStarted(): ScheduledCall[] {
    return [...this.#calls].filter(call => call.started && !call.settled)
  }

  #claim(call: ScheduledCall): boolean {
    if (call.recorded) return false
    call.recorded = true
    this.#calls.delete(call)
    return true
  }

  async #record(call: ScheduledCall): Promise<void> {
    if (!this.#claim(call)) return
    const result = call.result
    const write = result === undefined ? this.#writeFailure(call) : this.#writeResult(call, result)
    this.#pendingWrites.add(write)
    const finished = (): void => {
      this.#pendingWrites.delete(write)
    }
    write.then(finished, finished)
    await write
  }

  #writeFailure(call: ScheduledCall): Promise<void> {
    const failure = failureFromSettlement(call)
    this.#write(call, {
      isError: true,
      content: [{ type: 'text', text: failure.message }],
      errorInfo: { name: 'ToolCallFailure', code: failure.code } satisfies ToolErrorInfo,
    })
    return Promise.resolve()
  }

  async #writeResult(call: ScheduledCall, result: ToolExecutionResult): Promise<void> {
    const content = await this.#shapeContent(call.name, result.content)
    this.#write(call, {
      isError: result.isError,
      content,
      ...(result.isError && result.error.info !== undefined ? { errorInfo: result.error.info } : {}),
      ...(result.meta === undefined ? {} : { meta: result.meta }),
    })
  }

  #recordOutcome(call: ScheduledCall, outcome: DispatchOutcome): void {
    if (this.#claim(call)) this.#write(call, outcome)
  }

  #write(call: ScheduledCall, outcome: DispatchOutcome): void {
    const session = sessionOf(this.#deps.parent)
    if (session === undefined) return
    const identity = {
      rootCallId: this.#deps.parent.rootCallId,
      parentCallId: this.#deps.parent.callId,
      subCallId: call.subCallId,
      name: call.name,
      isError: outcome.isError,
    }
    const durable = {
      ...identity,
      arguments: call.durableArguments,
      ...(outcome.errorInfo === undefined ? {} : { error: outcome.errorInfo }),
      content: outcome.content,
      ...(outcome.meta === undefined ? {} : { meta: outcome.meta }),
    }
    if (this.#append(call, session, durable)) return
    this.#append(call, session, {
      ...identity,
      content: [{ type: 'text', text: `${call.name}: the durable copy of this call could not be serialized` }],
    })
  }

  #append(call: ScheduledCall, session: SessionAppender, payload: unknown): boolean {
    try {
      session.append('tool/ptc-dispatch', payload)
      return true
    } catch (error) {
      this.#deps.log(`codemode: could not append tool/ptc-dispatch for ${call.name}: ${messageOf(error)}`)
      return false
    }
  }

  #appendStart(call: ScheduledCall): void {
    const session = sessionOf(this.#deps.parent)
    if (session === undefined) return
    try {
      session.append('tool/ptc-dispatch-start', {
        rootCallId: this.#deps.parent.rootCallId,
        parentCallId: this.#deps.parent.callId,
        subCallId: call.subCallId,
        name: call.name,
        arguments: call.durableArguments,
      })
    } catch (error) {
      this.#deps.log(`codemode: could not append tool/ptc-dispatch-start for ${call.name}: ${messageOf(error)}`)
    }
  }

  async #shapeContent(name: string, content: ContentBlock[]): Promise<ContentBlock[]> {
    const dispatch = {
      name,
      content,
      ...(agentOf(this.#deps.parent) === undefined ? {} : { agent: agentOf(this.#deps.parent) }),
      ...(sessionOf(this.#deps.parent) === undefined ? {} : { session: sessionOf(this.#deps.parent) }),
    }
    try {
      const waterfall = waterfallOf(this.#deps.ctx)
      if (waterfall === undefined) return content
      const tools = this.#deps.ctx.tools
      const agent = agentOf(this.#deps.parent) as object | undefined
      const shaped = waterfall.call(this.#deps.ctx, scopeTarget(tools as object, agent), 'tools/ptc-dispatch-log', dispatch, () => Promise.resolve(content))
      return await this.#withinGrace(shaped, content)
    } catch (error) {
      this.#deps.log(`codemode: tools/ptc-dispatch-log listener failed for ${name}: ${messageOf(error)}; logging the original content`)
      return content
    }
  }

  async #withinGrace<T>(work: Promise<T>, fallback: T): Promise<T> {
    void work.catch(() => {})
    const outcome = await Promise.race([work, this.#grace.then((): undefined => undefined)])
    return outcome === undefined ? fallback : outcome
  }
}

function namedFailure(code: ToolFailureCode, toolName: string, detail: string): ToolCallFailure {
  return new ToolCallFailure(code, toolName, `[${code}] ${toolName}: ${detail}`)
}

function timeoutFailure(toolName: string, timeoutMs: number): ToolCallFailure {
  return new ToolCallFailure('TOOL_TIMEOUT', toolName, `[TOOL_TIMEOUT] ${toolName}: exceeded ${timeoutMs}ms`)
}

function timeoutErrorInfo(): ToolErrorInfo {
  return { name: 'ToolTimeoutError', code: 'TOOL_TIMEOUT' }
}

function abandonedOutcome(toolName: string, started: boolean): DispatchOutcome {
  return {
    isError: true,
    content: [{ type: 'text', text: started ? abandonDescription(toolName) : notStartedDescription(toolName) }],
    errorInfo: { name: 'ToolCallFailure', code: 'TOOL_FAILURE' } satisfies ToolErrorInfo,
  }
}

function failureFromToolResult(toolName: string, failure: ToolFailure): ToolCallFailure {
  const info = failure.info
  return namedFailure(toolFailureCode(info === undefined ? {} : info), toolName, failure.message)
}

function failureFromError(toolName: string, error: unknown): ToolCallFailure {
  return namedFailure(codeOfError(error), toolName, messageOf(error))
}

function failureFromSettlement(call: ScheduledCall): ToolCallFailure {
  return call.failure === undefined
    ? namedFailure('TOOL_FAILURE', call.name, 'settled without a result')
    : failureFromError(call.name, call.failure)
}

function codeOfError(error: unknown): ToolFailureCode {
  if (typeof error !== 'object' || error === null) return 'TOOL_FAILURE'
  const candidate = error as { readonly name?: unknown; readonly code?: unknown }
  return toolFailureCode({
    ...(typeof candidate.name === 'string' ? { name: candidate.name } : {}),
    ...(typeof candidate.code === 'string' ? { code: candidate.code } : {}),
  })
}

function defer(): Deferred {
  let resolvePromise!: (value: PtcJsonValue) => void
  let rejectPromise!: (error: unknown) => void
  const promise = new Promise<PtcJsonValue>((resolve, reject) => {
    resolvePromise = resolve
    rejectPromise = reject
  })
  return { promise, resolve: resolvePromise, reject: rejectPromise }
}

function agentOf(exec: ToolRunContext): Agent | undefined {
  return exec.agent as Agent | undefined
}

function toolSetOf(exec: ToolRunContext): ToolRunContext['toolSet'] {
  return exec.toolSet
}

function sessionOf(exec: ToolRunContext): SessionAppender | undefined {
  const agent = agentOf(exec)
  if (agent === undefined) return undefined
  return (agent as unknown as { session?: SessionAppender }).session
}

function waterfallOf(ctx: Context): ((this: unknown, self: unknown, name: string, payload: unknown, next: () => Promise<ContentBlock[]>) => Promise<ContentBlock[]>) | undefined {
  const waterfall = (ctx as unknown as { waterfall?: unknown }).waterfall
  return typeof waterfall === 'function'
    ? (waterfall as (this: unknown, self: unknown, name: string, payload: unknown, next: () => Promise<ContentBlock[]>) => Promise<ContentBlock[]>)
    : undefined
}

export function toJsonValue(value: unknown): PtcJsonValue {
  if (value === null) return null
  const type = typeof value
  if (type === 'string' || type === 'boolean') return value as string | boolean
  if (type === 'number') {
    const number = value as number
    if (!Number.isFinite(number)) throw new Error('tool arguments must be lossless JSON: non-finite number')
    return number
  }
  if (Array.isArray(value)) return value.map(item => toJsonValue(item))
  if (type === 'object') {
    const source = value as Record<string, unknown>
    const result: Record<string, PtcJsonValue> = {}
    for (const [key, item] of Object.entries(source)) {
      if (item === undefined) throw new Error(`tool arguments must be lossless JSON: "${key}" is undefined`)
      result[key] = toJsonValue(item)
    }
    return result
  }
  throw new Error(`tool arguments must be lossless JSON (received ${type})`)
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
