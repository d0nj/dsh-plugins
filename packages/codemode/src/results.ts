import { randomUUID } from 'node:crypto'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { ContentBlock, ImageBlock } from '@deepseek-ai/dsh-llm'

export const MAX_SURFACED_IMAGES = 8

export const MAX_LISTED_FAILURES = 5

const IMAGE_MEDIA_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])

export interface RunCodeImage {
  readonly attachmentId: string
  readonly mediaType: string
  readonly bytes: number
  readonly width: number
  readonly height: number
  readonly name?: string
}

export interface RunCodeFailure {
  readonly name: string
  readonly code: string
}

export interface ImageSurface {
  readonly images: RunCodeImage[]
  readonly withheld: number
}

export function imagesFromContent(content: readonly ContentBlock[]): RunCodeImage[] {
  const images: RunCodeImage[] = []
  for (const block of content) {
    if (block.type !== 'image') continue
    const image = asImage(block.attachment)
    if (image !== undefined) images.push(image)
  }
  return images
}

export function capImages(images: readonly RunCodeImage[]): ImageSurface {
  return {
    images: images.slice(0, MAX_SURFACED_IMAGES),
    withheld: Math.max(0, images.length - MAX_SURFACED_IMAGES),
  }
}

export function imageBlocks(images: readonly RunCodeImage[]): ContentBlock[] {
  return images.map(imageBlock)
}

function imageBlock(image: RunCodeImage): ContentBlock {
  const block: ImageBlock = {
    type: 'image',
    attachment: {
      attachmentId: image.attachmentId,
      mediaType: image.mediaType,
      bytes: image.bytes,
      width: image.width,
      height: image.height,
      ...(image.name === undefined ? {} : { name: image.name }),
    } as ImageBlock['attachment'],
  }
  return block
}

export function formatCaughtFailures(failures: readonly RunCodeFailure[]): string {
  if (failures.length === 0) return ''
  const shown = failures.slice(0, MAX_LISTED_FAILURES).map(failure => `${failure.name} [${failure.code}]`).join(', ')
  const hidden = failures.length - Math.min(failures.length, MAX_LISTED_FAILURES)
  const head = failures.length === 1 ? 'Caught nested failure (1): ' : `Caught nested failures (${failures.length}): `
  return `${head}${shown}${hidden > 0 ? `, and ${hidden} more.` : '.'}`
}

export function formatWithheldImages(count: number): string {
  return count === 1 ? '1 image was withheld from this result.' : `${count} images were withheld from this result.`
}

export function renderJsonValue(value: unknown): string {
  if (typeof value === 'string') return value
  return JSON.stringify(value, null, 2) ?? String(value)
}

const RUNTIME_MARKER_SOURCE = String.raw`app\.asar|DeepSeek(?:%20| )Harness|\.dsh[\\/]plugins`

const RUNTIME_MARKER = new RegExp(RUNTIME_MARKER_SOURCE, 'u')

const SINGLE_QUOTED_RUNTIME_PATH = new RegExp(String.raw`'[^'\n]*?(?:${RUNTIME_MARKER_SOURCE})[^'\n]*?'`, 'gu')

const DOUBLE_QUOTED_RUNTIME_PATH = new RegExp(String.raw`"[^"\n]*?(?:${RUNTIME_MARKER_SOURCE})[^"\n]*?"`, 'gu')

const PATH_ROOT = /(?<![A-Za-z0-9_.~@%+\-\\/:])(?:[A-Za-z]:[\\/]|file:\/\/|\/|\\\\)/gu

const FRAME_START = /\bat\s+(?:async\s+|new\s+)?/gu

const ANONYMOUS_FRAME = /\bat\s+(?:async\s+|new\s+)?(?:Object\.<anonymous>|<anonymous>)/u

export function redactRuntimeFrames(text: string): string {
  if (!RUNTIME_MARKER.test(text) && !ANONYMOUS_FRAME.test(text)) return text
  let changed = false
  const kept: string[] = []
  for (const line of text.split('\n')) {
    if (isRuntimeFrameLine(line)) {
      changed = true
      continue
    }
    const clean = stripRuntimePaths(line)
    if (clean === line) {
      kept.push(line)
      continue
    }
    changed = true
    const collapsed = clean.replace(/[ \t]{2,}/gu, ' ').trimEnd()
    if (collapsed.trim() !== '') kept.push(collapsed)
  }
  if (!changed) return text
  return kept
    .filter((line, index, all) => line !== '' || all[index - 1] !== '')
    .join('\n')
    .trim()
}

function isRuntimeFrameLine(line: string): boolean {
  const frame = /^\s*at\s+(?:async\s+|new\s+)?(\S+)/u.exec(line)
  if (frame === null) return false
  if (RUNTIME_MARKER.test(line)) return true
  const symbol = frame[1] ?? ''
  return symbol === 'Object.<anonymous>' || symbol === '<anonymous>'
}

function stripRuntimePaths(line: string): string {
  return stripBareRuntimePaths(stripQuotedRuntimePaths(stripInlineFrames(line)))
}

function stripInlineFrames(line: string): string {
  let output = line
  for (;;) {
    const marker = RUNTIME_MARKER.exec(output)
    if (marker === null) return output
    const frame = [...output.slice(0, marker.index).matchAll(FRAME_START)].at(-1)
    if (frame === undefined) return output
    const bodyStart = frame.index + frame[0].length
    const body = output.slice(bodyStart)
    const offset = marker.index - bodyStart
    const open = body.lastIndexOf('(', offset)
    const close = open === -1 ? -1 : body.indexOf(')', offset)
    const end = close === -1 ? output.length : bodyStart + close + 1
    output = `${output.slice(0, frame.index)}${output.slice(end)}`
  }
}

function stripQuotedRuntimePaths(line: string): string {
  return line.replace(SINGLE_QUOTED_RUNTIME_PATH, "''").replace(DOUBLE_QUOTED_RUNTIME_PATH, '""')
}

function stripBareRuntimePaths(line: string): string {
  let output = line
  for (;;) {
    const marker = RUNTIME_MARKER.exec(output)
    if (marker === null) return output
    const start = runtimePathStart(output, marker.index)
    const end = runtimePathEnd(output, marker.index + marker[0].length)
    output = `${output.slice(0, start)}${output.slice(end)}`
  }
}

function runtimePathStart(line: string, markerStart: number): number {
  const root = [...line.slice(0, markerStart).matchAll(PATH_ROOT)].at(-1)
  return root?.index ?? markerStart
}

function runtimePathEnd(line: string, from: number): number {
  const tail = /^[^\s"'`<>|,;()\[\]{}]*/u.exec(line.slice(from))
  return from + (tail?.[0].length ?? 0)
}

let spillRoot: string | undefined

async function ensureSpillRoot(): Promise<string> {
  if (spillRoot === undefined) spillRoot = await mkdtemp(join(tmpdir(), 'dsh-codemode-spill-'))
  return spillRoot
}

export async function spillText(text: string, label: string): Promise<string | undefined> {
  try {
    const root = await ensureSpillRoot()
    const path = join(root, `${spillLabel(label)}-${randomUUID()}.txt`)
    await writeFile(path, text, { encoding: 'utf8', mode: 0o600, flag: 'wx' })
    return path
  } catch {
    return undefined
  }
}

function spillLabel(label: string): string {
  const safe = label.replace(/[^A-Za-z0-9._-]/gu, '_')
  return safe === '' ? 'output' : safe
}

export async function spillTruncatedText(text: string, limit: number, label: string): Promise<string | undefined> {
  if (limit <= 0 || text.length <= limit) return undefined
  return await spillText(text, label)
}

function asImage(value: unknown): RunCodeImage | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const record = value as Record<string, unknown>
  const attachmentId = record.attachmentId
  const mediaType = record.mediaType
  const bytes = record.bytes
  const width = record.width
  const height = record.height
  const name = record.name
  if (typeof attachmentId !== 'string' || attachmentId === '') return undefined
  if (typeof mediaType !== 'string' || !IMAGE_MEDIA_TYPES.has(mediaType)) return undefined
  if (!isDimension(width) || !isDimension(height)) return undefined
  return {
    attachmentId,
    mediaType,
    bytes: typeof bytes === 'number' && Number.isInteger(bytes) && bytes >= 0 ? bytes : 0,
    width,
    height,
    ...(typeof name === 'string' && name !== '' ? { name } : {}),
  }
}

function isDimension(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0
}
