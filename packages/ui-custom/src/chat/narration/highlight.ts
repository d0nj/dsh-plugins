import { specOf } from './language.js'
import type { CodeLanguage } from './language.js'

export type CodeTone = 'plain' | 'keyword' | 'string' | 'number' | 'comment' | 'call'

export interface CodeSpan {
  readonly text: string
  readonly tone: CodeTone
}

export interface LexState {
  readonly block: string | null
  readonly multiline: string | null
}

export const FRESH_STATE: LexState = { block: null, multiline: null }

export interface LexResult {
  readonly spans: readonly CodeSpan[]
  readonly state: LexState
}

const IDENTIFIER = /[A-Za-z_$][\w$]*/y
const NUMBER = /0[xXbB][\da-fA-F_]+|\d[\d_]*(?:\.\d+)?(?:[eE][+-]?\d+)?/y

function push(spans: CodeSpan[], text: string, tone: CodeTone): void {
  if (text.length === 0) return
  const last = spans[spans.length - 1]
  if (last !== undefined && last.tone === tone) {
    spans[spans.length - 1] = { text: last.text + text, tone }
    return
  }
  spans.push({ text, tone })
}

function scanSameLine(text: string, start: number, close: string): number {
  let index = start + close.length
  while (index < text.length) {
    if (text.charAt(index) === '\\') {
      index += 2
      continue
    }
    if (text.startsWith(close, index)) return index + close.length
    index += 1
  }
  return text.length
}

function scanMultiline(text: string, start: number, close: string): number {
  let index = start + close.length
  while (index < text.length) {
    if (text.charAt(index) === '\\') {
      index += 2
      continue
    }
    if (text.startsWith(close, index)) return index + close.length
    index += 1
  }
  return -1
}

function hashAllowed(text: string, index: number): boolean {
  if (index === 0) return true
  return /\s/u.test(text.charAt(index - 1))
}

function nextIsCall(text: string, from: number): boolean {
  let index = from
  while (index < text.length && (text.charAt(index) === ' ' || text.charAt(index) === '\t')) index += 1
  return text.charAt(index) === '('
}

export function lexLine(text: string, state: LexState, language: CodeLanguage): LexResult {
  const spec = specOf(language)
  const spans: CodeSpan[] = []
  let block = state.block
  let multiline = state.multiline
  let index = 0

  while (index < text.length) {
    if (block !== null) {
      const close = text.indexOf(block, index)
      const end = close < 0 ? text.length : close + block.length
      push(spans, text.slice(index, end), 'comment')
      index = end
      if (close < 0) break
      block = null
      continue
    }

    if (multiline !== null) {
      const close = scanMultiline(text, index, multiline)
      if (close < 0) {
        push(spans, text.slice(index), 'string')
        index = text.length
        break
      }
      push(spans, text.slice(index, close), 'string')
      index = close
      multiline = null
      continue
    }

    const rest = text.slice(index)
    const char = text.charAt(index)

    const marker = spec.lineComments.find(
      (candidate) => rest.startsWith(candidate) && (candidate !== '#' || hashAllowed(text, index)),
    )
    if (marker !== undefined) {
      push(spans, rest, 'comment')
      break
    }

    if (spec.block !== null && rest.startsWith(spec.block[0])) {
      const close = text.indexOf(spec.block[1], index + spec.block[0].length)
      if (close < 0) {
        push(spans, rest, 'comment')
        block = spec.block[1]
        break
      }
      const end = close + spec.block[1].length
      push(spans, text.slice(index, end), 'comment')
      index = end
      continue
    }

    if (spec.multiline !== null && rest.startsWith(spec.multiline)) {
      const close = scanMultiline(text, index, spec.multiline)
      if (close < 0) {
        push(spans, rest, 'string')
        multiline = spec.multiline
        index = text.length
        break
      }
      push(spans, text.slice(index, close), 'string')
      index = close
      continue
    }

    if (spec.quotes.includes(char)) {
      const end = scanSameLine(text, index, char)
      push(spans, text.slice(index, end), 'string')
      index = end
      continue
    }

    NUMBER.lastIndex = index
    const number = NUMBER.exec(text)
    if (number !== null) {
      push(spans, number[0], 'number')
      index += number[0].length
      continue
    }

    IDENTIFIER.lastIndex = index
    const identifier = IDENTIFIER.exec(text)
    if (identifier !== null) {
      const word = identifier[0]
      const lookup = spec.caseInsensitive ? word.toLowerCase() : word
      const end = index + word.length
      if (spec.keywords.has(lookup)) push(spans, word, 'keyword')
      else if (nextIsCall(text, end)) push(spans, word, 'call')
      else push(spans, word, 'plain')
      index = end
      continue
    }

    push(spans, char, 'plain')
    index += 1
  }

  return { spans, state: { block, multiline } }
}

export function lexLines(lines: readonly string[], language: CodeLanguage): CodeSpan[][] {
  let state = FRESH_STATE
  const output: CodeSpan[][] = []
  for (const line of lines) {
    const result = lexLine(line, state, language)
    state = result.state
    output.push([...result.spans])
  }
  return output
}

export function highlightLine(text: string, language: CodeLanguage = 'unknown'): CodeSpan[] {
  return [...lexLine(text, FRESH_STATE, language).spans]
}
