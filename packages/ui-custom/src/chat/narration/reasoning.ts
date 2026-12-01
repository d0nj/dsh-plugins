const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/u

interface Fence {
  readonly marker: string
  readonly length: number
}

interface StripState {
  body: string
  partial: string
  fence: Fence | undefined
  elided: boolean
  blank: boolean
}

function closesFence(line: string, fence: Fence): boolean {
  const match = FENCE.exec(line)
  if (match === null) return false
  const token = match[1] ?? ''
  return token[0] === fence.marker && token.length >= fence.length && (match[2] ?? '').trim().length === 0
}

function opensFence(line: string): Fence | undefined {
  const match = FENCE.exec(line)
  if (match === null) return undefined
  const token = match[1] ?? ''
  const marker = token[0]
  if (marker === undefined) return undefined
  return { marker, length: token.length }
}

const BLANK_STRIP: StripState = {
  body: '',
  partial: '',
  fence: undefined,
  elided: false,
  blank: false,
}

function gapOf(state: StripState): string {
  if (state.body.length === 0) return ''
  return state.blank ? '\n\n' : '\n'
}

function keepLine(state: StripState, line: string): void {
  if (line.length === 0) {
    if (state.body.length > 0) state.blank = true
    return
  }
  state.body += gapOf(state) + line
  state.blank = false
}

function commitLine(state: StripState, line: string): void {
  if (state.fence !== undefined) {
    if (closesFence(line, state.fence)) state.fence = undefined
    return
  }
  const opened = opensFence(line)
  if (opened === undefined) {
    keepLine(state, line)
    return
  }
  state.fence = opened
  state.elided = true
}

function feed(state: StripState, text: string): StripState {
  if (text.length === 0) return state
  const next: StripState = { ...state }
  const lines = (state.partial + text).split('\n')
  next.partial = lines.pop() ?? ''
  for (const line of lines) commitLine(next, line)
  return next
}

function renderStrip(state: StripState): string {
  let body = state.body
  let elided = state.elided
  const partial = state.partial
  if (partial.length > 0 && state.fence === undefined) {
    if (opensFence(partial) === undefined) body += gapOf(state) + partial
    else elided = true
  }
  if (body.length === 0) return ''
  return elided ? body + '\n\u2026' : body
}

export class StrippedText {
  #state: StripState = BLANK_STRIP
  #mark: StripState = BLANK_STRIP

  get text(): string {
    return renderStrip(this.#state)
  }

  push(text: string): void {
    this.#state = feed(this.#state, text)
  }

  mark(): void {
    this.#mark = this.#state
  }

  rewind(): void {
    this.#state = this.#mark
  }
}

export function stripCodeBlocks(source: string): string {
  const stripped = new StrippedText()
  stripped.push(source)
  return stripped.text
}

export const WORD_ANIMATION_LIMIT = 400

export const WORD_TEXT_LIMIT = 4000

export function splitWords(source: string): string[] {
  const tokens = source.match(/\s+|\S+/gu)
  return tokens ?? (source.length === 0 ? [] : [source])
}
