import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  argsSummary,
  cardDataOf,
  commandOf,
  createToolNarration,
  fileDiffOf,
  liveCallOf,
  patchTextOf,
  tailPreview,
  toolArgsText,
  toolDuration,
  toolIconShape,
  toolOutputText,
  toolPhase,
  toolRoot,
} from './tool.js'
import type { ReactApi } from './assistant.js'
import { CSS } from './style.js'

interface Element {
  readonly type: unknown
  readonly props: Record<string, unknown>
  readonly children: readonly unknown[]
}

function fakeReact(): ReactApi {
  const createElement = (type: unknown, props?: Record<string, unknown> | null, ...children: unknown[]): unknown => ({
    type,
    props: props ?? {},
    children,
  })
  let state: unknown
  let started = false
  return {
    createElement,
    useState: <T,>(initial: T | (() => T)) => {
      if (!started) {
        state = typeof initial === 'function' ? (initial as () => T)() : initial
        started = true
      }
      const update = (next: T | ((previous: T) => T)): void => {
        state = typeof next === 'function' ? (next as (previous: T) => T)(state as T) : next
      }
      return [state as T, update] as [T, (next: T | ((prev: T) => T)) => void]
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

function classesOf(node: unknown): string[] {
  if (Array.isArray(node)) return node.flatMap(classesOf)
  if (!isElement(node)) return []
  const own = typeof node.props.className === 'string' ? [node.props.className] : []
  return own.concat(...node.children.map(classesOf))
}

function countClass(node: unknown, name: string): number {
  return classesOf(node).filter((value) => value.split(' ').includes(name)).length
}

function findByClass(node: unknown, name: string): Element | undefined {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findByClass(child, name)
      if (found !== undefined) return found
    }
    return undefined
  }
  if (!isElement(node)) return undefined
  if (typeof node.props.className === 'string' && node.props.className.split(' ').includes(name)) return node
  for (const child of node.children) {
    const found = findByClass(child, name)
    if (found !== undefined) return found
  }
  return undefined
}

function nodeOf(root: unknown): unknown {
  return { data: { root } }
}

const preparing = {
  callId: 'call-1',
  name: 'edit',
  phase: 'preparing',
  time: 1000,
  args: {
    keys: () => ['file_path', 'old_string'],
    text: (key: string) => (key === 'file_path' ? 'packages/core/src/server.rs' : undefined),
  },
}

const started = {
  callId: 'call-2',
  name: 'pwsh',
  phase: 'start',
  time: 1000,
  callTime: 900,
  argsRaw: '{"command":"pnpm test --filter core"}',
  args: { keys: () => [], text: () => undefined },
}

const result = {
  kind: 'tool-result',
  callId: 'call-2',
  name: 'pwsh',
  time: 4200,
  callTime: 1000,
  call: { name: 'pwsh', argsRaw: '{"command":"pnpm test"}' },
  args: { keys: () => [], text: () => undefined },
  content: [
    { type: 'text', text: 'stdout line one\n' },
    { type: 'text', text: 'stdout line two' },
  ],
  isError: false,
  subCalls: [],
}

const failed = {
  kind: 'tool-result',
  callId: 'call-3',
  name: 'pwsh',
  time: 2000,
  callTime: 1000,
  call: null,
  args: { keys: () => [], text: () => undefined },
  content: [{ type: 'text', text: 'boom' }],
  isError: true,
  error: { name: 'Error', code: 'E_FAIL', reason: 'command exited 1' },
  subCalls: [],
}

const longBody = Array.from({ length: 40 }, (_value, index) => 'line ' + String(index)).join('\n')

const longRun = {
  kind: 'tool-result',
  callId: 'call-13',
  name: 'pwsh',
  time: 2000,
  callTime: 1000,
  call: { name: 'pwsh', argsRaw: JSON.stringify({ command: 'run' }) },
  args: { keys: () => [], text: () => undefined },
  content: [{ type: 'text', text: longBody }],
  isError: false,
  subCalls: [],
}

const narration = createToolNarration(fakeReact())

describe('toolPhase', () => {
  it('distinguishes the three stages by shape', () => {
    assert.equal(toolPhase(preparing), 'preparing')
    assert.equal(toolPhase(started), 'start')
    assert.equal(toolPhase(result), 'result')
    assert.equal(toolPhase(undefined), 'result')
  })
})

describe('toolRoot', () => {
  it('reads the root block from the node payload', () => {
    assert.equal(toolRoot(nodeOf(result)), result)
    assert.equal(toolRoot({ data: {} }), undefined)
    assert.equal(toolRoot(null), undefined)
  })
})

describe('liveCallOf', () => {
  it('lets the narration read a partial argument while preparing', () => {
    const call = liveCallOf(preparing)
    assert.equal(call?.phase, 'preparing')
    assert.equal(call?.args.text('file_path'), 'packages/core/src/server.rs')
  })

  it('reports a result as dispatched so its arguments read as complete', () => {
    assert.equal(liveCallOf(result)?.phase, 'start')
  })

  it('refuses a block without identity', () => {
    assert.equal(liveCallOf({ name: 'read' }), undefined)
  })
})

describe('toolArgsText', () => {
  it('never echoes the raw JSON of a dispatched call', () => {
    assert.equal(toolArgsText(started), '')
  })

  it('never echoes arguments that are still streaming', () => {
    assert.equal(toolArgsText(preparing), '')
  })

  it('drops an unparseable raw string instead of echoing it', () => {
    assert.equal(toolArgsText({ phase: 'start', argsRaw: '{not json' }), '')
  })

  it('summarises the arguments the header does not already show', () => {
    assert.equal(
      toolArgsText({ phase: 'start', argsRaw: '{"job_id":"none","reason":"placeholder"}' }),
      'job_id none \u00b7 reason placeholder',
    )
  })
})

describe('toolOutputText', () => {
  it('joins every text block in order', () => {
    assert.equal(toolOutputText(result).output, 'stdout line one\nstdout line two')
  })

  it('keeps the failure reason and flags the error', () => {
    const read = toolOutputText(failed)
    assert.equal(read.isError, true)
    assert.ok(read.output.includes('boom'))
    assert.ok(read.output.includes('command exited 1'))
  })
})

describe('toolDuration', () => {
  it('measures a settled call between dispatch and result', () => {
    assert.equal(toolDuration(result, 99_999), 3200)
  })

  it('counts up while the call is still running', () => {
    assert.equal(toolDuration(started, 1500), 600)
  })
})

describe('fileDiffOf', () => {
  it('builds a diff for an edit call', () => {
    const view = fileDiffOf('edit', { file_path: 'a.ts', old_string: 'x', new_string: 'y' })
    assert.equal(view?.path, 'a.ts')
    assert.equal(view?.before, 'x')
    assert.equal(view?.after, 'y')
  })

  it('treats a write as a full addition', () => {
    const view = fileDiffOf('write', { file_path: 'new.ts', content: 'line' })
    assert.equal(view?.before, '')
    assert.equal(view?.after, 'line')
  })

  it('ignores a call without both sides', () => {
    assert.equal(fileDiffOf('edit', { file_path: 'a.ts' }), undefined)
    assert.equal(fileDiffOf('read', { file_path: 'a.ts' }), undefined)
    assert.equal(fileDiffOf('edit', undefined), undefined)
  })
})

describe('tailPreview', () => {
  it('keeps a short output whole', () => {
    assert.deepEqual(tailPreview('a\nb', 5), { shown: 'a\nb', hidden: 0 })
  })

  it('keeps the tail and counts what it hid', () => {
    const preview = tailPreview('a\nb\nc\nd', 2)
    assert.equal(preview.shown, 'c\nd')
    assert.equal(preview.hidden, 2)
  })

  it('reports an empty output', () => {
    assert.deepEqual(tailPreview(''), { shown: '', hidden: 0 })
  })
})

describe('commandOf / patchTextOf', () => {
  it('extracts a shell command for the shell tools only', () => {
    assert.equal(commandOf('pwsh', { command: 'ls' }), 'ls')
    assert.equal(commandOf('bash', { command: 'ls' }), 'ls')
    assert.equal(commandOf('read', { command: 'ls' }), undefined)
  })

  it('extracts a unified patch', () => {
    assert.equal(patchTextOf('apply_patch', { patch: '*** Begin Patch' }), '*** Begin Patch')
    assert.equal(patchTextOf('edit', { patch: 'x' }), undefined)
  })
})

describe('argsSummary', () => {
  it('keeps the secondary arguments and drops the ones the header shows', () => {
    const summary = argsSummary({ file_path: 'a.ts', limit: 18, offset: 86 })
    assert.equal(summary, 'limit 18 \u00b7 offset 86')
  })

  it('describes arrays and objects without dumping them', () => {
    assert.equal(argsSummary({ paths: ['a', 'b'], options: { deep: true } }), 'paths 2 items \u00b7 options 1 field')
  })

  it('is empty when every argument is already in the header', () => {
    assert.equal(argsSummary({ command: 'ls', description: 'list' }), '')
  })

  it('is empty without arguments', () => {
    assert.equal(argsSummary(undefined), '')
  })
})

describe('toolIconShape', () => {
  it('settles the two terminal states', () => {
    assert.equal(toolIconShape('done'), 'check')
    assert.equal(toolIconShape('failed'), 'cross')
  })
})

describe('cardDataOf', () => {
  it('derives a card once and reuses it for the same block', () => {
    const first = cardDataOf(result)
    assert.ok(first !== undefined)
    assert.equal(cardDataOf(result), first, 'a settled card must not be re-derived')
    assert.notEqual(cardDataOf({ ...result }), first)
  })

  it('refuses a block that is not an object', () => {
    assert.equal(cardDataOf(null), undefined)
    assert.equal(cardDataOf('nope'), undefined)
  })
})

describe('ToolNarration', () => {
  it('shows the target as the arguments are still being written', () => {
    const tree = narration({ node: nodeOf(preparing) })
    const text = textOf(tree)
    assert.ok(text.includes('Editing'), 'expected the verb, got: ' + text)
    assert.ok(text.includes('server.rs'), 'expected the target, got: ' + text)
    assert.ok(text.includes('preparing'), 'expected the stage, got: ' + text)
  })

  it('renders a shell command as a command line, not as JSON', () => {
    const tree = narration({ node: nodeOf(result) })
    const text = textOf(tree)
    assert.ok(text.includes('pnpm test'), 'expected the command, got: ' + text)
    assert.ok(text.includes('stdout line one'), 'expected the output, got: ' + text)
    assert.equal(countClass(tree, 'd0nj-tool-args'), 0, 'a shell call must not dump its JSON arguments')
  })

  it('renders an edit as a diff instead of raw arguments', () => {
    const edit = {
      kind: 'tool-result',
      callId: 'call-9',
      name: 'edit',
      time: 2000,
      callTime: 1000,
      call: {
        name: 'edit',
        argsRaw: JSON.stringify({
          file_path: 'packages/core/src/server.rs',
          old_string: 'let a = 1;\nlet b = 2;',
          new_string: 'let a = 1;\nlet b = 3;',
        }),
      },
      args: { keys: () => [], text: () => undefined },
      content: [],
      isError: false,
      subCalls: [],
    }
    const tree = narration({ node: nodeOf(edit) })
    const text = textOf(tree)
    assert.equal(countClass(tree, 'd0nj-diff'), 1, 'expected a diff block')
    assert.equal(countClass(tree, 'd0nj-tool-args'), 0, 'the diff replaces the JSON arguments')
    assert.ok(text.includes('let b = 2;'), 'expected the removed line, got: ' + text)
    assert.ok(text.includes('let b = 3;'), 'expected the added line, got: ' + text)
    assert.ok(text.includes('+1 \u22121'), 'expected the change stat, got: ' + text)
  })

  it('drops the redundant success message of a file edit', () => {
    const edit = {
      kind: 'tool-result',
      callId: 'call-10',
      name: 'edit',
      time: 2000,
      callTime: 1000,
      call: {
        name: 'edit',
        argsRaw: JSON.stringify({ file_path: 'a.ts', old_string: 'x', new_string: 'y' }),
      },
      args: { keys: () => [], text: () => undefined },
      content: [{ type: 'text', text: 'The file a.ts has been updated successfully.' }],
      isError: false,
      subCalls: [],
    }
    const tree = narration({ node: nodeOf(edit) })
    assert.ok(!textOf(tree).includes('has been updated successfully'), 'the diff already says it worked')
    assert.equal(countClass(tree, 'd0nj-tool-output'), 0)
    assert.equal(countClass(tree, 'd0nj-diff'), 1)
  })

  it('still shows the output text when a file edit fails', () => {
    const edit = {
      kind: 'tool-result',
      callId: 'call-11',
      name: 'edit',
      time: 2000,
      callTime: 1000,
      call: {
        name: 'edit',
        argsRaw: JSON.stringify({ file_path: 'a.ts', old_string: 'x', new_string: 'y' }),
      },
      args: { keys: () => [], text: () => undefined },
      content: [{ type: 'text', text: 'old_string was not found' }],
      isError: true,
      subCalls: [],
    }
    const tree = narration({ node: nodeOf(edit) })
    assert.ok(textOf(tree).includes('old_string was not found'))
    assert.equal(countClass(tree, 'd0nj-tool-output'), 1)
  })

  it('keeps a long output to its tail until expanded', () => {
    const tree = narration({ node: nodeOf(longRun) })
    const text = textOf(tree)
    assert.ok(text.includes('\u2026 28 earlier lines'), 'expected the hidden-line marker, got: ' + text.slice(0, 200))
    const fold = findByClass(tree, 'd0nj-tool-fold')
    assert.equal(fold?.props['data-expanded'], 'false', 'the earlier lines start folded')
    assert.equal(findByClass(tree, 'd0nj-tool-fold-body'), undefined, 'the collapsed fold keeps its contents unmounted')
    assert.ok(!textOf(fold).includes('line 0'), 'nothing of the earlier output is parsed into elements yet')
    assert.ok(text.includes('line 39'), 'the tail of the output is visible')
    assert.equal(countClass(tree, 'd0nj-tool-more'), 1, 'the toggle opens the fold')
    const data = cardDataOf(longRun)
    const head = (data?.foldSpans ?? []).map((span) => span.text).join('')
    const tail = (data?.outputSpans ?? []).map((span) => span.text).join('')
    assert.equal(head + '\n' + tail, longBody, 'the fold and the tail rejoin into the whole output')
  })

  it('mounts the fold on the first expand and keeps it mounted afterwards', () => {
    const panel = createToolNarration(fakeReact())
    const closed = panel({ node: nodeOf(longRun) })
    assert.equal(findByClass(closed, 'd0nj-tool-fold')?.props['data-expanded'], 'false')
    assert.equal(findByClass(closed, 'd0nj-tool-fold-body'), undefined, 'a collapsed card never mounts the fold body')

    const toggle = findByClass(closed, 'd0nj-tool-more')?.props['onClick'] as () => void
    toggle()
    const opened = panel({ node: nodeOf(longRun) })
    const body = findByClass(opened, 'd0nj-tool-fold-body')
    assert.ok(textOf(body).includes('line 0'), 'the first expand mounts the earlier lines')

    const collapse = findByClass(opened, 'd0nj-tool-more')?.props['onClick'] as () => void
    collapse()
    const again = panel({ node: nodeOf(longRun) })
    assert.equal(findByClass(again, 'd0nj-tool-fold')?.props['data-expanded'], 'false', 'the fold closes again')
    assert.ok(textOf(findByClass(again, 'd0nj-tool-fold-body')).includes('line 0'), 'the mounted fold body stays mounted')
  })

  it('holds the diff back until the call settles', () => {
    const running = {
      callId: 'call-18',
      name: 'edit',
      phase: 'start',
      time: 1000,
      callTime: 1000,
      call: {
        name: 'edit',
        argsRaw: JSON.stringify({ file_path: 'a.ts', old_string: 'x', new_string: 'y' }),
      },
      args: { keys: () => [], text: () => undefined },
      content: [],
    }
    const live = narration({ node: nodeOf(running) })
    assert.equal(countClass(live, 'd0nj-diff'), 0, 'a streaming edit has no diff to derive yet')
    assert.ok(textOf(live).includes('Editing'), 'the header still names the running call')
    const settled = { ...running, kind: 'tool-result', time: 2000 }
    assert.equal(countClass(narration({ node: nodeOf(settled) }), 'd0nj-diff'), 1, 'the diff arrives with the result')
  })

  it('caps the output a running call carries', () => {
    const run = {
      ...longRun,
      callId: 'call-19',
      kind: undefined,
      phase: 'start',
      content: [{ type: 'text', text: 'head\n' + 'x'.repeat(20_000) + '\ntail' }],
    }
    const text = textOf(narration({ node: nodeOf(run) }))
    assert.ok(text.includes('tail'), 'the live tail stays visible')
    assert.ok(!text.includes('head'), 'the earlier output waits for the result')
  })

  it('carries an ANSI attribute opened in the fold into the tail', () => {
    const run = {
      ...longRun,
      callId: 'call-16',
      content: [{ type: 'text', text: '\u001b[1m' + longBody + '\u001b[22m' }],
    }
    const data = cardDataOf(run)
    const head = data?.foldSpans ?? []
    const tail = data?.outputSpans ?? []
    assert.ok(head.length > 0 && tail.length > 0, 'expected spans on both sides of the seam')
    assert.ok(head.every((span) => span.bold), 'the fold keeps the attribute it opened with')
    assert.ok(tail.every((span) => span.bold), 'a span cut at the seam keeps the head attribute')
    assert.equal(head.map((span) => span.text).join('') + '\n' + tail.map((span) => span.text).join(''), longBody)
  })

  it('keeps the whole output of a call that is still running', () => {
    const run = { ...longRun, callId: 'call-17', kind: undefined, phase: 'start' }
    const tree = narration({ node: nodeOf(run) })
    const text = textOf(tree)
    assert.equal(countClass(tree, 'd0nj-tool-more'), 0, 'a running call has no disclosure')
    assert.equal(countClass(tree, 'd0nj-tool-fold'), 0, 'a running call keeps its output unfolded')
    assert.ok(text.includes('line 0'), 'the head of a running output stays visible')
    assert.ok(text.includes('line 39'), 'the tail of a running output stays visible')
  })

  it('expands and collapses the fold through the toggle', () => {
    const panel = createToolNarration(fakeReact())
    const folded = panel({ node: nodeOf(longRun) })
    const closed = findByClass(folded, 'd0nj-tool-more')
    assert.ok(closed !== undefined, 'expected the toggle while folded')
    assert.equal(closed.props['aria-expanded'], false)
    assert.equal(closed.props['aria-controls'], 'd0nj-tool-fold-' + longRun.callId)

    const onToggle = closed.props['onClick'] as () => void
    onToggle()
    const opened = panel({ node: nodeOf(longRun) })
    assert.equal(findByClass(opened, 'd0nj-tool-fold')?.props['data-expanded'], 'true', 'the toggle opens the fold')
    const open = findByClass(opened, 'd0nj-tool-more')
    assert.equal(open?.props['aria-expanded'], true)
    assert.equal(textOf(open), 'collapse', 'the open fold offers to collapse')

    assert.ok(open !== undefined)
    const onCollapse = open.props['onClick'] as () => void
    onCollapse()
    const again = panel({ node: nodeOf(longRun) })
    assert.equal(findByClass(again, 'd0nj-tool-fold')?.props['data-expanded'], 'false', 'the toggle closes the fold again')
    assert.equal(textOf(findByClass(again, 'd0nj-tool-more')), '\u2026 28 earlier lines')
  })

  it('prints a shell command once, in the command block only', () => {
    const tree = narration({ node: nodeOf(result) })
    const text = textOf(tree)
    const occurrences = text.split('pnpm test').length - 1
    assert.equal(occurrences, 1, 'the header must not repeat the command')
  })

  it('collapses blank runs so the tail is never an empty block', () => {
    const body = ['first', '', '', '', 'second', '', '', '', 'third'].join('\n')
    const run = {
      kind: 'tool-result',
      callId: 'call-14',
      name: 'pwsh',
      time: 2000,
      callTime: 1000,
      call: { name: 'pwsh', argsRaw: JSON.stringify({ command: 'git diff' }) },
      args: { keys: () => [], text: () => undefined },
      content: [{ type: 'text', text: body }],
      isError: false,
      subCalls: [],
    }
    const text = textOf(narration({ node: nodeOf(run) }))
    assert.ok(!text.includes('\n\n\n'), 'consecutive blank lines must be collapsed')
    assert.ok(text.includes('first'))
    assert.ok(text.includes('third'))
  })

  it('shows a read as one metadata line plus clean content', () => {
    const read = {
      kind: 'tool-result',
      callId: 'call-15',
      name: 'read',
      time: 2000,
      callTime: 1000,
      call: {
        name: 'read',
        argsRaw: JSON.stringify({ file_path: 'packages/ui-custom/src/client/panel.ts', limit: 18, offset: 86 }),
      },
      args: { keys: () => [], text: () => undefined },
      content: [{ type: 'text', text: '<content>\n95:\n96: /** Shared inline styles. */\n</content>' }],
      isError: false,
      subCalls: [],
    }
    const tree = narration({ node: nodeOf(read) })
    const text = textOf(tree)
    assert.equal(countClass(tree, 'd0nj-tool-meta'), 1, 'expected the one-line argument summary')
    assert.equal(countClass(tree, 'd0nj-tool-args'), 0, 'no JSON argument block')
    assert.ok(!text.includes('"file_path"'), 'the path is not repeated as JSON')
    assert.ok(text.includes('offset 86'), 'the secondary arguments survive')
    assert.ok(!text.includes('</content>'), 'the model-facing envelope is stripped')
    assert.ok(text.includes('96: /** Shared inline styles. */'), 'the content is untouched')
  })

  it('falls back to the whole argument set for a tool it does not narrate', () => {
    const unknown = {
      kind: 'tool-result',
      callId: 'call-16',
      name: 'plugin_manager',
      time: 2000,
      callTime: 1000,
      call: { name: 'plugin_manager', argsRaw: JSON.stringify({ input: 'install the bundle' }) },
      args: { keys: () => [], text: () => undefined },
      content: [{ type: 'text', text: 'installed' }],
      isError: false,
      subCalls: [],
    }
    const tree = narration({ node: nodeOf(unknown) })
    assert.equal(countClass(tree, 'd0nj-tool-args'), 1, 'an unknown tool shows the arguments no other block renders')
    assert.ok(textOf(tree).includes('input install the bundle'), 'expected the argument line, got: ' + textOf(tree))
  })

  it('spins a throbber while a dispatched call runs', () => {
    const tree = narration({ node: nodeOf(started) })
    assert.equal(countClass(tree, 'd0nj-spin-arc'), 1, 'expected the spinner arc')
    assert.equal(countClass(tree, 'd0nj-spin-track'), 1, 'expected the spinner track')
    assert.equal(countClass(tree, 'd0nj-beat-dot'), 0)
  })

  it('beats a dot while the arguments are still arriving', () => {
    const tree = narration({ node: nodeOf(preparing) })
    assert.equal(countClass(tree, 'd0nj-beat-dot'), 1, 'expected the pulsing dot')
    assert.equal(countClass(tree, 'd0nj-spin-arc'), 0)
  })

  it('stops animating once the call settles', () => {
    for (const block of [result, failed]) {
      const tree = narration({ node: nodeOf(block) })
      assert.equal(countClass(tree, 'd0nj-spin-arc'), 0, 'a settled call must not spin')
      assert.equal(countClass(tree, 'd0nj-beat-dot'), 0, 'a settled call must not pulse')
    }
  })

  it('marks a failed call', () => {
    const tree = narration({ node: nodeOf(failed) })
    assert.equal(countClass(tree, 'd0nj-tool'), 1)
    assert.ok(textOf(tree).includes('failed'))
  })

  it('renders nested calls', () => {
    const tree = narration({ node: nodeOf({ ...result, subCalls: [preparing] }) })
    assert.ok(textOf(tree).includes('Editing'))
    assert.equal(countClass(tree, 'd0nj-tool-sub'), 1)
  })

  it('renders nothing without a root block', () => {
    assert.equal(narration({ node: { data: {} } }), null)
  })
})

describe('fold stylesheet', () => {
  it('collapses the row track by default and opens it on the expanded attribute', () => {
    assert.match(CSS, /\.d0nj-tool-fold\s*\{[^}]*grid-template-rows:\s*0fr/u)
    assert.match(CSS, /\.d0nj-tool-fold\[data-expanded="true"\]\s*\{[^}]*grid-template-rows:\s*1fr/u)
  })

  it('drops the card animations and the fold transition under reduced motion', () => {
    const reduced = CSS.split('@media')
      .filter((part) => part.startsWith(' (prefers-reduced-motion: reduce)'))
      .join('')
    assert.match(reduced, /\.d0nj-card\b[^{]*\{ animation: none; \}/u)
    assert.match(reduced, /\.d0nj-tool-fold\b[^{]*\{ transition: none; \}/u)
  })
})
