import { PacedText, RateMeter, pairSafeLength } from '../../chat/narration/pacing.js'
import { StrippedText, WORD_ANIMATION_LIMIT, WORD_TEXT_LIMIT, splitWords } from '../../chat/narration/reasoning.js'
import {
  formatElapsed,
  formatRate,
  livePhase,
  narrateCall,
  splitPath,
  workingLabel,
} from '../../chat/narration/live.js'
import type { LiveCall } from '../../chat/narration/live.js'
import { renderGlyph } from './icons.js'
import { followTail } from './follow.js'
import { PHASE_COLOUR } from './style.js'

export interface ReactApi {
  createElement(
    type: unknown,
    props?: Record<string, unknown> | null,
    ...children: unknown[]
  ): unknown
  useState<T>(initial: T | (() => T)): [T, (next: T | ((prev: T) => T)) => void]
  useEffect(effect: () => void | (() => void), deps?: readonly unknown[]): void
  useRef<T>(initial: T): { current: T }
}

interface ArgReader {
  text(key: string): string | undefined
}

interface LegacySlice {
  readonly runningCalls?: unknown
  readonly partial?: unknown
}

type Selector = (snapshot: unknown) => unknown

export interface AssistantNodeProps {
  readonly node?: unknown
  readonly groupPart?: string | undefined
  readonly renderFactorySlot?: ((id: string, input: unknown) => unknown) | undefined
  readonly useChat?: ((select: Selector) => unknown) | undefined
}

export type AssistantStatus = 'running' | 'settled' | 'interrupted'

const NO_SELECT: (select: Selector) => unknown = () => undefined

const RUNNING_CALLS: Selector = (snapshot) => legacyOf(snapshot)?.runningCalls

const MISSING_ARGS: ArgReader = { text: () => undefined }

const EMPTY_CALLS: readonly LiveCall[] = []

export const REASONING_FACTORY = 'conversation.chat.reasoning.content'

function legacyOf(snapshot: unknown): LegacySlice | undefined {
  if (snapshot === null || typeof snapshot !== 'object') return undefined
  const legacy = (snapshot as { legacy?: unknown }).legacy
  return legacy !== null && typeof legacy === 'object' ? (legacy as LegacySlice) : undefined
}

export function toLiveCalls(raw: unknown): LiveCall[] {
  if (!Array.isArray(raw)) return []
  const calls: LiveCall[] = []
  for (const entry of raw) {
    if (entry === null || typeof entry !== 'object') continue
    const record = entry as { callId?: unknown; name?: unknown; phase?: unknown; time?: unknown; args?: unknown }
    if (typeof record.callId !== 'string' || typeof record.name !== 'string') continue
    const source = record.args
    const usable =
      source !== null && typeof source === 'object' && typeof (source as ArgReader).text === 'function'
    calls.push({
      callId: record.callId,
      name: record.name,
      phase: record.phase === 'start' ? 'start' : 'preparing',
      time: typeof record.time === 'number' ? record.time : 0,
      args: usable ? (source as ArgReader) : MISSING_ARGS,
    })
  }
  return calls
}

export function assistantStatus(node: unknown): AssistantStatus {
  if (node === null || typeof node !== 'object') return 'settled'
  const data = (node as { data?: unknown }).data
  if (data === null || typeof data !== 'object') return 'settled'
  const status = (data as { status?: unknown }).status
  return status === 'running' || status === 'interrupted' ? status : 'settled'
}

export function blocksOf(node: unknown): readonly unknown[] {
  if (node === null || typeof node !== 'object') return []
  const data = (node as { data?: unknown }).data
  if (data === null || typeof data !== 'object') return []
  const blocks = (data as { blocks?: unknown }).blocks
  return Array.isArray(blocks) ? blocks : []
}

export function textOfBlocks(blocks: readonly unknown[], kind: 'reasoning' | 'text'): string {
  let text = ''
  for (const block of blocks) {
    if (block === null || typeof block !== 'object') continue
    const entry = block as { kind?: unknown; text?: unknown }
    if (entry.kind !== kind || typeof entry.text !== 'string') continue
    text += entry.text
  }
  return text
}

function pairedText(text: string): string {
  return text.slice(0, pairSafeLength(text))
}

function usePacedText(React: ReactApi, target: string, animating: boolean): string {
  const [shown, setShown] = React.useState(() => pairedText(target))
  const stream = React.useRef({ seen: pairedText(target), queue: new PacedText() })
  React.useEffect(() => {
    const state = stream.current
    const previouslySeen = state.seen
    if (!target.startsWith(previouslySeen)) {
      state.queue.reset()
      state.seen = pairedText(target)
      setShown(state.seen)
      return
    }
    const delta = pairedText(target.slice(previouslySeen.length))
    if (delta.length === 0) return
    if (!animating) {
      state.queue.reset()
      state.seen = pairedText(target)
      setShown(state.seen)
      return
    }
    state.seen = previouslySeen + delta
    state.queue.push(delta)
    let frame = 0
    const step = (): void => {
      const chunk = state.queue.take()
      if (chunk.length === 0) {
        frame = 0
        return
      }
      setShown((previous) => previous + chunk)
      frame = state.queue.pending > 0 ? requestAnimationFrame(step) : 0
    }
    frame = requestAnimationFrame(step)
    return () => {
      if (frame !== 0) cancelAnimationFrame(frame)
    }
  }, [target, animating])
  return shown
}

function useClock(
  React: ReactApi,
  working: boolean,
  meter: { current: RateMeter },
  charsOf: () => number,
): { now: number; rate: number } {
  const [now, setNow] = React.useState(() => Date.now())
  const [rate, setRate] = React.useState(0)
  React.useEffect(() => {
    if (!working) {
      meter.current.reset()
      setRate(0)
      return
    }
    const tick = setInterval(() => {
      const at = Date.now()
      setNow(at)
      setRate(meter.current.sample(at, charsOf()))
    }, 100)
    return () => clearInterval(tick)
  }, [working])
  return { now, rate }
}

function callRow(React: ReactApi, call: LiveCall, now: number): unknown {
  const narration = narrateCall(call, 220)
  const parts = splitPath(narration.argument)
  const spent = call.time > 0 ? formatElapsed(Math.max(0, now - call.time)) : ''
  return React.createElement(
    'div',
    { key: call.callId, className: 'd0nj-narr-call', 'data-preparing': String(narration.preparing) },
    React.createElement('span', { className: 'd0nj-narr-verb' }, narration.verb),
    React.createElement(
      'span',
      { className: 'd0nj-narr-arg' },
      parts.directory.length > 0
        ? React.createElement('span', { className: 'd0nj-narr-dir' }, parts.directory)
        : null,
      React.createElement('span', { className: 'd0nj-narr-base' }, parts.base),
      React.createElement('span', { className: 'd0nj-narr-caret' }),
    ),
    spent.length > 0 ? React.createElement('span', { className: 'd0nj-narr-spent' }, spent) : null,
  )
}

type BlockKind = 'reasoning' | 'text' | 'other'

interface Streamed {
  readonly reasoning: string
  readonly answer: string
}

interface StreamCache {
  blocks: readonly unknown[]
  answer: string
  strip: StrippedText
  kind: BlockKind
  text: string
  marked: string
}

function emptyStreamCache(): StreamCache {
  return { blocks: [], answer: '', strip: new StrippedText(), kind: 'other', text: '', marked: '' }
}

function kindOf(block: unknown): BlockKind {
  if (block === null || typeof block !== 'object') return 'other'
  const kind = (block as { kind?: unknown }).kind
  return kind === 'reasoning' || kind === 'text' ? kind : 'other'
}

function textOfBlock(block: unknown, kind: BlockKind): string {
  if (kind === 'other' || block === null || typeof block !== 'object') return ''
  const text = (block as { text?: unknown }).text
  return typeof text === 'string' ? text : ''
}

function appendPiece(cache: StreamCache, kind: BlockKind, text: string): void {
  if (kind === 'reasoning') cache.strip.push(text)
  else if (kind === 'text') cache.answer += text
}

function markLast(cache: StreamCache, kind: BlockKind, text: string): void {
  cache.kind = kind
  cache.text = text
  cache.marked = cache.answer
  cache.strip.mark()
}

function appendBlocks(cache: StreamCache, blocks: readonly unknown[], from: number): void {
  for (let at = from; at < blocks.length; at += 1) {
    const kind = kindOf(blocks[at])
    const text = textOfBlock(blocks[at], kind)
    if (at === blocks.length - 1) markLast(cache, kind, text)
    appendPiece(cache, kind, text)
  }
  cache.blocks = blocks
}

function rebuildStreams(cache: StreamCache, blocks: readonly unknown[]): void {
  cache.answer = ''
  cache.strip = new StrippedText()
  appendBlocks(cache, blocks, 0)
}

function reuseLast(cache: StreamCache, blocks: readonly unknown[], index: number): boolean {
  const kind = kindOf(blocks[index])
  if (kind !== cache.kind) return false
  const text = textOfBlock(blocks[index], kind)
  cache.blocks = blocks
  if (text.startsWith(cache.text)) {
    appendPiece(cache, kind, text.slice(cache.text.length))
    cache.text = text
    return true
  }
  cache.strip.rewind()
  cache.answer = cache.marked
  appendPiece(cache, kind, text)
  cache.text = text
  return true
}

function streamed(cache: StreamCache): Streamed {
  return { reasoning: cache.strip.text, answer: cache.answer }
}

function deriveStreams(cache: StreamCache, blocks: readonly unknown[]): Streamed {
  const previous = cache.blocks
  if (previous === blocks) return streamed(cache)
  const limit = Math.min(previous.length, blocks.length) - 1
  let index = 0
  while (index < limit && previous[index] === blocks[index]) index += 1
  if (previous.length === index) {
    appendBlocks(cache, blocks, index)
    return streamed(cache)
  }
  if (previous.length - 1 === index) {
    if (blocks.length === previous.length && reuseLast(cache, blocks, index)) return streamed(cache)
    if (blocks.length > previous.length) {
      cache.strip.rewind()
      cache.answer = cache.marked
      appendBlocks(cache, blocks, index)
      return streamed(cache)
    }
  }
  rebuildStreams(cache, blocks)
  return streamed(cache)
}

type ElementFactory = ReactApi['createElement']

const WORD = /\S/u

function wordBody(h: ElementFactory, shown: string, animating: boolean): unknown {
  if (!animating || shown.length > WORD_TEXT_LIMIT) return shown
  const words = splitWords(shown)
  if (words.length === 0 || words.length > WORD_ANIMATION_LIMIT) return shown
  return words.map((word, index) =>
    h('span', { key: String(index), className: WORD.test(word) ? 'd0nj-word' : undefined }, word),
  )
}

function useFollowRef(React: ReactApi): (element: unknown) => void {
  const attached = React.useRef<HTMLElement | undefined>(undefined)
  const attach = React.useRef<((element: unknown) => void) | undefined>(undefined)
  if (attach.current === undefined) {
    attach.current = (element: unknown): void => {
      if (element === null || typeof element !== 'object') return
      const scroller = element as HTMLElement
      if (attached.current === scroller) return
      const content = scroller.firstElementChild
      if (!(content instanceof HTMLElement)) return
      attached.current = scroller
      followTail(scroller, content)
    }
  }
  return attach.current
}

export function createAssistantNarration(React: ReactApi): (props: AssistantNodeProps) => unknown {
  const h = React.createElement

  function PacedReasoning(props: { readonly target: string; readonly animating: boolean }): unknown {
    const shown = usePacedText(React, props.target, props.animating)
    const follow = useFollowRef(React)
    const body = React.useRef<{ shown: string; animating: boolean; content: unknown } | undefined>(undefined)
    if (body.current === undefined || body.current.shown !== shown || body.current.animating !== props.animating) {
      body.current = { shown, animating: props.animating, content: wordBody(h, shown, props.animating) }
    }
    return h(
      'div',
      { className: 'd0nj-narr-think-body', ref: follow },
      h('pre', { className: 'd0nj-narr-think-text' }, body.current.content),
    )
  }

  function PacedAnswer(props: {
    readonly target: string
    readonly animating: boolean
    readonly factory: ((id: string, input: unknown) => unknown) | undefined
  }): unknown {
    const shown = usePacedText(React, props.target, props.animating)
    const follow = useFollowRef(React)
    const content =
      typeof props.factory === 'function'
        ? props.factory(REASONING_FACTORY, { text: shown, running: props.animating })
        : h('div', { className: 'd0nj-narr-plain' }, shown)
    return h('div', { className: 'd0nj-narr-answer', ref: follow }, content)
  }

  return function AssistantNarration(props: AssistantNodeProps): unknown {
    const useChat = props.useChat ?? NO_SELECT

    const status = assistantStatus(props.node)
    const streaming = status === 'running'
    const blocks = blocksOf(props.node)
    const streams = React.useRef<StreamCache | undefined>(undefined)
    if (streams.current === undefined) streams.current = emptyStreamCache()
    const derived = deriveStreams(streams.current, blocks)
    const reasoningTarget = derived.reasoning
    const answer = derived.answer
    const part = typeof props.groupPart === 'string' ? props.groupPart : undefined
    const showReasoning = part !== 'response'
    const showAnswer = part !== 'reasoning'

    const rawCalls = useChat(RUNNING_CALLS)
    const cache = React.useRef<{ raw: unknown; value: LiveCall[] } | undefined>(undefined)
    if (cache.current === undefined || cache.current.raw !== rawCalls) {
      cache.current = { raw: rawCalls, value: toLiveCalls(rawCalls) }
    }
    const calls = streaming ? cache.current.value : EMPTY_CALLS

    const meter = React.useRef(new RateMeter())
    const charsRef = React.useRef(0)
    charsRef.current = reasoningTarget.length + answer.length
    const { now, rate } = useClock(React, streaming, meter, () => charsRef.current)

    const start = React.useRef(0)
    React.useEffect(() => {
      if (streaming && start.current === 0) start.current = Date.now()
      if (!streaming) start.current = 0
    }, [streaming])

    const [thinkingOpen, setThinkingOpen] = React.useState(true)
    const toggleThinking = (): void => {
      setThinkingOpen((previous) => !previous)
    }

    const phase = livePhase(calls, answer, reasoningTarget, streaming)
    const elapsed = start.current === 0 ? 0 : Math.max(0, now - start.current)
    const hasReasoning = reasoningTarget.length > 0

    const header = streaming && showReasoning
      ? h(
          'button',
          {
            type: 'button',
            className: 'd0nj-narr-live',
            'data-working': 'true',
            'data-phase': phase,
            'aria-expanded': hasReasoning ? thinkingOpen : undefined,
            onClick: hasReasoning ? toggleThinking : undefined,
          },
          renderGlyph(React, 'spin', {
            className: 'd0nj-narr-glyph',
            style: { color: PHASE_COLOUR[phase] ?? PHASE_COLOUR.idle },
          }),
          h('span', { className: 'd0nj-narr-elapsed' }, formatElapsed(elapsed)),
          h('span', { className: 'd0nj-narr-sep', 'aria-hidden': 'true' }, '\u00b7'),
          h('span', { className: 'd0nj-narr-label' }, workingLabel({ calls, phase, seed: start.current })),
          phase === 'holding'
            ? h(
                'span',
                { className: 'd0nj-dots', 'aria-hidden': 'true' },
                [0, 1, 2].map((index) => h('span', { key: String(index), className: 'd0nj-dot' })),
              )
            : null,
          rate > 0 ? h('span', { className: 'd0nj-narr-rate' }, formatRate(rate)) : null,
        )
      : null

    const roster =
      calls.length > 0 && showReasoning
        ? h('div', { className: 'd0nj-narr-calls' }, calls.map((call) => callRow(React, call, now)))
        : null

    const thinkingBody =
      showReasoning && thinkingOpen && hasReasoning
        ? h(PacedReasoning, { target: reasoningTarget, animating: streaming })
        : null

    const thinking =
      hasReasoning && showReasoning
        ? h(
            'div',
            { className: 'd0nj-narr-think' },
            streaming
              ? null
              : h(
                  'button',
                  {
                    type: 'button',
                    className: 'd0nj-narr-think-head',
                    'aria-expanded': thinkingOpen,
                    onClick: toggleThinking,
                  },
                  renderGlyph(React, 'chevron', { className: 'd0nj-narr-chevron' }),
                  h('span', { className: 'd0nj-narr-think-label' }, 'Thinking'),
                ),
            thinkingBody,
          )
        : null

    const factory = props.renderFactorySlot
    const answerNode =
      answer.length > 0 && showAnswer
        ? h(PacedAnswer, { target: answer, animating: streaming, factory })
        : null

    if (header === null && roster === null && thinking === null && answerNode === null) return null

    return h('div', { className: 'd0nj-narr' }, header, roster, thinking, answerNode)
  }
}
