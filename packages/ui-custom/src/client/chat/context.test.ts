import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import type { ReactApi } from './assistant.js'
import { contextTextOf, contextViewOf, createContextNarration, previewOf } from './context.js'

interface Element {
  readonly type: unknown
  readonly props: Record<string, unknown>
  readonly children: readonly unknown[]
}

function fakeReact(): ReactApi {
  const createElement = (
    type: unknown,
    props?: Record<string, unknown> | null,
    ...children: unknown[]
  ): unknown => ({ type, props: props ?? {}, children })
  return {
    createElement,
    useState: <T,>(initial: T | (() => T)) => {
      const value = typeof initial === 'function' ? (initial as () => T)() : initial
      return [value, () => {}] as [T, (next: T | ((prev: T) => T)) => void]
    },
    useEffect: () => {},
    useRef: <T,>(initial: T) => ({ current: initial }),
  } as ReactApi
}

function isElement(value: unknown): value is Element {
  return value !== null && typeof value === 'object' && 'type' in value && 'children' in value
}

function textOf(node: unknown): string {
  if (typeof node === 'string') return node
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (!isElement(node)) return ''
  return node.children.map(textOf).join('')
}

function findClass(node: unknown, name: string): Element | undefined {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findClass(child, name)
      if (found !== undefined) return found
    }
    return undefined
  }
  if (!isElement(node)) return undefined
  const own = typeof node.props.className === 'string' ? node.props.className.split(' ') : []
  if (own.includes(name)) return node
  for (const child of node.children) {
    const found = findClass(child, name)
    if (found !== undefined) return found
  }
  return undefined
}

function contextNode(data: Record<string, unknown>): unknown {
  return { kind: 'context', data: { kind: 'context', ...data } }
}

const card = createContextNarration(fakeReact())

describe('contextTextOf', () => {
  it('joins the text of every content block', () => {
    assert.equal(contextTextOf([{ text: 'one' }, { text: 'two' }]), 'one\ntwo')
  })

  it('reads a nested content array', () => {
    assert.equal(contextTextOf([{ content: [{ text: 'inner' }] }]), 'inner')
  })

  it('returns an empty string for anything else', () => {
    assert.equal(contextTextOf(null), '')
    assert.equal(contextTextOf(42), '')
  })
})

describe('contextViewOf', () => {
  it('reads the producer, the form and the text', () => {
    const view = contextViewOf(
      contextNode({
        producer: { role: 'recall', label: 'AGENTS.md' },
        form: 'instructions',
        content: [{ text: 'rules' }],
      }),
    )
    assert.deepEqual(view, { role: 'recall', label: 'AGENTS.md', form: 'instructions', text: 'rules' })
  })

  it('treats a missing producer as an unlabelled injection', () => {
    const view = contextViewOf(contextNode({ content: [{ text: 'x' }] }))
    assert.equal(view?.role, 'inject')
    assert.equal(view?.label, null)
    assert.equal(view?.form, null)
  })

  it('refuses a node of another kind', () => {
    assert.equal(contextViewOf({ kind: 'tool-call', data: { kind: 'tool-call' } }), undefined)
    assert.equal(contextViewOf(null), undefined)
  })
})

describe('previewOf', () => {
  it('keeps short text whole', () => {
    assert.deepEqual(previewOf('a\nb'), { shown: 'a\nb', hidden: 0 })
  })

  it('hides the lines past the preview window', () => {
    assert.deepEqual(previewOf('a\nb\nc\nd'), { shown: 'a\nb', hidden: 2 })
  })

  it('reports an empty text', () => {
    assert.deepEqual(previewOf(''), { shown: '', hidden: 0 })
  })
})

describe('ContextNarration', () => {
  it('renders a collapsed card with a two-line preview and the hidden count', () => {
    const tree = card({
      node: contextNode({
        producer: { role: 'inject', label: 'src/a.ts' },
        form: 'catalog',
        content: [{ text: 'one\ntwo\nthree\nfour' }],
      }),
    })
    const head = findClass(tree, 'd0nj-ctx-head')
    assert.equal(head?.props['aria-expanded'], false)
    const text = textOf(tree)
    assert.ok(text.includes('context injection'))
    assert.ok(text.includes('src/a.ts'))
    assert.ok(text.includes('catalog'))
    assert.ok(text.includes('4 lines'))
    assert.equal(textOf(findClass(tree, 'd0nj-ctx-body')), 'one\ntwo')
    assert.ok(text.includes('\u2026 2 more'))
  })

  it('titles a recall as a recall', () => {
    const tree = card({
      node: contextNode({ producer: { role: 'recall', label: null }, content: [{ text: 'x' }] }),
    })
    assert.ok(textOf(tree).includes('context recall'))
  })

  it('renders nothing for a node of another kind', () => {
    assert.equal(card({ node: { kind: 'user', data: { kind: 'user' } } }), null)
  })
})