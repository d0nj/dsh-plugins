import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { ToolDiffView } from './client/toolview.js'
import type { ToolViewProps } from './client/toolview.js'

interface Element {
  readonly type: unknown
  readonly props: Record<string, unknown>
  readonly children: readonly unknown[]
}

function isElement(value: unknown): value is Element {
  return typeof value === 'object' && value !== null && 'type' in value && 'props' in value && 'children' in value
}

function mount(props: ToolViewProps): { render: () => Element } {
  const slots: unknown[] = []
  let cursor = 0
  const createElement = (type: unknown, elementProps?: unknown, ...children: unknown[]): Element => ({
    type,
    props: (elementProps ?? {}) as Record<string, unknown>,
    children,
  })
  const useState = <T>(initial: T): [T, (next: T) => void] => {
    const index = cursor
    cursor += 1
    if (!(index in slots)) slots[index] = initial
    const set = (next: T): void => {
      slots[index] = next
    }
    return [slots[index] as T, set]
  }
  const render = (): Element => {
    cursor = 0
    return ToolDiffView({ createElement, useState }, props) as Element
  }
  return { render }
}

function textOf(node: unknown): string {
  if (typeof node === 'string') return node
  if (typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (isElement(node)) return textOf(node.children)
  return ''
}

function elementsOf(node: unknown, found: Element[] = []): Element[] {
  if (isElement(node)) {
    found.push(node)
    elementsOf(node.children, found)
  } else if (Array.isArray(node)) {
    for (const child of node) elementsOf(child, found)
  }
  return found
}

function settledWrite(after: string): ToolViewProps {
  return {
    phase: 'result',
    toolName: 'write',
    cwd: 'D:\\repo',
    home: 'D:\\',
    block: { meta: { operation: 'create', path: 'src/a.ts', diffs: [{ path: 'src/a.ts', before: null, after }] } },
  }
}

describe('ToolDiffView', () => {
  it('renders the action, the shortened path and the counts', () => {
    const tree = mount(settledWrite('const x = 1')).render()
    const text = textOf(tree)
    assert.match(text, /Writing/u)
    assert.equal(tree.props['data-d0nj-diff'], '')
    assert.match(text, /src\/a\.ts/u)
    assert.match(text, /\+1/u)
    assert.match(text, /\u22120/u)
    assert.match(text, /done/u)
  })

  it('colours tokens with the host shiki variables', () => {
    const tree = mount(settledWrite('const x = 1')).render()
    const spans = elementsOf(tree).filter((element) => element.type === 'span')
    const keyword = spans.find((span) => textOf(span) === 'const')
    const style = keyword?.props.style as Record<string, string> | undefined
    assert.equal(style?.color, 'var(--shiki-token-keyword)')
  })

  it('tints added and removed rows differently', () => {
    const props: ToolViewProps = {
      phase: 'result',
      toolName: 'edit',
      cwd: 'D:\\repo',
      block: { meta: { path: 'src/b.ts', diffs: [{ path: 'src/b.ts', before: 'a\nkeep', after: 'b\nkeep' }] } },
    }
    const tree = mount(props).render()
    const tinted = elementsOf(tree)
      .map((element) => element.props.style as Record<string, string> | undefined)
      .filter((style) => typeof style?.background === 'string' && style.background.includes('color-mix'))
    assert.equal(tinted.length, 2)
    const backgrounds = tinted.map((style) => String(style?.background))
    assert.ok(backgrounds.some((background) => background.includes('state-success-primary')), 'additions are tinted green')
    assert.ok(backgrounds.some((background) => background.includes('state-error-primary')), 'deletions are tinted red')
    const text = textOf(tree)
    assert.match(text, /Editing/u)
    assert.match(text, /\+1/u)
    assert.match(text, /\u22121/u)
  })

  it('previews a running edit from its arguments', () => {
    const props: ToolViewProps = {
      phase: 'start',
      toolName: 'edit',
      block: { args: { file_path: 'src/c.ts', old_string: 'old', new_string: 'new' } },
    }
    const text = textOf(mount(props).render())
    assert.match(text, /Editing/u)
    assert.match(text, /running/u)
    assert.match(text, /\+1/u)
    assert.match(text, /\u22121/u)
  })

  it('reports a failed call', () => {
    const text = textOf(mount({ phase: 'result', toolName: 'write', block: { isError: true } }).render())
    assert.match(text, /failed/u)
  })

  it('renders only the header when there is nothing to diff yet', () => {
    const tree = mount({ phase: 'preparing', toolName: 'apply_patch', block: {} }).render()
    assert.equal(tree.children.length, 1)
    assert.match(textOf(tree), /preparing/u)
  })

  it('collapses the body when the header is clicked', () => {
    const view = mount(settledWrite('const x = 1'))
    const expanded = view.render()
    assert.equal(expanded.children.length, 2)
    const header = expanded.children[0]
    assert.ok(isElement(header))
    const onClick = header.props.onClick
    assert.equal(typeof onClick, 'function')
    ;(onClick as () => void)()
    const collapsed = view.render()
    assert.equal(collapsed.children.length, 1)
    assert.doesNotMatch(textOf(collapsed), /const x = 1/u)
    assert.match(textOf(collapsed), /\+1/u)
  })

  it('opens the file from the path without collapsing the card', () => {
    const opened: string[] = []
    let stopped = false
    const view = mount({ ...settledWrite('const x = 1'), openFile: (path) => { opened.push(path) } })
    const expanded = view.render()
    const path = elementsOf(expanded).find((element) => textOf(element) === 'src/a.ts')
    const onClick = path?.props.onClick as ((event: { stopPropagation: () => void }) => void) | undefined
    assert.equal(typeof onClick, 'function')
    onClick?.({ stopPropagation: () => { stopped = true } })
    assert.deepEqual(opened, ['src/a.ts'], 'the path is handed over as the host reported it')
    assert.equal(stopped, true, 'the click must not also toggle the card')
    assert.equal(view.render().children.length, 2)
  })

  it('caps a very large hunk and says how many lines it hid', () => {
    const lines = Array.from({ length: 500 }, (_, index) => `line${String(index)}`).join('\n')
    const text = textOf(mount(settledWrite(lines)).render())
    assert.match(text, /\u2026 100 more lines/u)
  })
})
