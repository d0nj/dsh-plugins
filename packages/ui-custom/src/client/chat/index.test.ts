import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { Context } from '@deepseek-ai/cordis'

import { ASSISTANT_KEY, CONTEXT_KEY, TOOL_KEY, flagsOf, registerChat } from './index.js'
import type { ReactApi } from './assistant.js'

interface Mount {
  readonly key: string | undefined
  disposed: boolean
}

interface ChatHarness {
  readonly mounts: readonly Mount[]
  set(value: unknown): void
  teardown(): void
}

function fakeReact(): ReactApi {
  return {
    createElement: (type: unknown, props?: Record<string, unknown> | null, ...children: unknown[]) => ({
      type,
      props: props ?? {},
      children,
    }),
    useState: <T,>(initial: T | (() => T)): [T, (next: T | ((prev: T) => T)) => void] => [
      typeof initial === 'function' ? (initial as () => T)() : initial,
      () => {},
    ],
    useEffect: () => {},
    useRef: <T,>(initial: T) => ({ current: initial }),
  }
}

function stubDocument(): () => void {
  const scope = globalThis as unknown as { document?: unknown }
  const previous = scope.document
  scope.document = {
    getElementById: () => null,
    createElement: () => ({ id: '', textContent: '', remove: () => {} }),
    head: { appendChild: () => {} },
  }
  return () => {
    if (previous === undefined) delete scope.document
    else scope.document = previous
  }
}

function chatHarness(initial: unknown): ChatHarness {
  const mounts: Mount[] = []
  const effects: (() => void)[] = []
  const listeners = new Set<() => void>()
  let value = initial
  const form = {
    getSnapshot: () => ({ value, writable: true }),
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  }
  const ctx = {
    effect: (effect: () => () => void) => {
      effects.push(effect())
    },
    slots: {
      inject: (_owner: string, callback: () => () => void) => {
        const dispose = callback()
        return () => {
          dispose()
        }
      },
      register: (options: { readonly key?: string }) => {
        const mount: Mount = { key: options.key, disposed: false }
        mounts.push(mount)
        return () => {
          mount.disposed = true
        }
      },
    },
    configForms: { get: () => form },
  }
  const restoreDocument = stubDocument()
  registerChat(ctx as unknown as Context, fakeReact())
  return {
    mounts,
    set: (next: unknown) => {
      value = next
      for (const listener of listeners) listener()
    },
    teardown: () => {
      for (const dispose of effects.reverse()) dispose()
      restoreDocument()
    },
  }
}

function mountedKeys(harness: ChatHarness): (string | undefined)[] {
  return harness.mounts.map((mount) => mount.key)
}

function activeKeys(harness: ChatHarness): (string | undefined)[] {
  return harness.mounts.filter((mount) => !mount.disposed).map((mount) => mount.key)
}

function disposedKeys(harness: ChatHarness): (string | undefined)[] {
  return harness.mounts.filter((mount) => mount.disposed).map((mount) => mount.key)
}

describe('flagsOf', () => {
  it('reads the nested narration section', () => {
    assert.deepEqual(flagsOf({ narration: { liveReasoning: false } }), {
      liveReasoning: false,
      verboseTools: true,
      contextCards: true,
    })
  })

  it('reads the legacy flat shape', () => {
    assert.deepEqual(flagsOf({ verboseTools: false, contextCards: false }), {
      liveReasoning: true,
      verboseTools: false,
      contextCards: false,
    })
  })

  it('turns every renderer off when the master switch is off', () => {
    const off = { liveReasoning: false, verboseTools: false, contextCards: false }
    assert.deepEqual(flagsOf({ narration: { enabled: false } }), off)
    assert.deepEqual(flagsOf({ enabled: false }), off)
  })

  it('defaults to every renderer for a missing config', () => {
    const on = { liveReasoning: true, verboseTools: true, contextCards: true }
    assert.deepEqual(flagsOf(undefined), on)
    assert.deepEqual(flagsOf({}), on)
  })
})

describe('registerChat', () => {
  it('mounts the three chat renderers by default', () => {
    const harnessed = chatHarness({})
    try {
      assert.deepEqual(mountedKeys(harnessed), [ASSISTANT_KEY, TOOL_KEY, CONTEXT_KEY])
      assert.deepEqual(disposedKeys(harnessed), [])
    } finally {
      harnessed.teardown()
    }
  })

  it('mounts nothing while the master switch is off', () => {
    const harnessed = chatHarness({ narration: { enabled: false } })
    try {
      assert.deepEqual(harnessed.mounts, [])
    } finally {
      harnessed.teardown()
    }
  })

  it('mounts nothing for a flat config with the master switch off', () => {
    const harnessed = chatHarness({ enabled: false })
    try {
      assert.deepEqual(harnessed.mounts, [])
    } finally {
      harnessed.teardown()
    }
  })

  for (const [flag, key] of [
    ['liveReasoning', ASSISTANT_KEY],
    ['verboseTools', TOOL_KEY],
    ['contextCards', CONTEXT_KEY],
  ] as const) {
    it(`disposes only the ${key} mount when ${flag} turns off`, () => {
      const harnessed = chatHarness({})
      try {
        harnessed.set({ narration: { [flag]: false } })
        assert.deepEqual(disposedKeys(harnessed), [key])
        assert.equal(activeKeys(harnessed).length, 2)
      } finally {
        harnessed.teardown()
      }
    })
  }

  it('keeps one occupant after an off and on toggle', () => {
    const harnessed = chatHarness({})
    try {
      harnessed.set({ narration: { contextCards: false } })
      harnessed.set({ narration: { contextCards: true } })
      assert.equal(harnessed.mounts.filter((mount) => mount.key === CONTEXT_KEY).length, 2)
      assert.deepEqual(activeKeys(harnessed), [ASSISTANT_KEY, TOOL_KEY, CONTEXT_KEY])
    } finally {
      harnessed.teardown()
    }
  })

  it('honours the legacy flat shape', () => {
    const harnessed = chatHarness({ contextCards: false })
    try {
      assert.deepEqual(mountedKeys(harnessed), [ASSISTANT_KEY, TOOL_KEY])
    } finally {
      harnessed.teardown()
    }
  })

  it('mounts every renderer again when the master switch turns back on', () => {
    const harnessed = chatHarness({ narration: { enabled: false } })
    try {
      harnessed.set({ narration: { enabled: true } })
      assert.deepEqual(activeKeys(harnessed), [ASSISTANT_KEY, TOOL_KEY, CONTEXT_KEY])
    } finally {
      harnessed.teardown()
    }
  })

  it('disposes every mount on unload', () => {
    const harnessed = chatHarness({})
    harnessed.teardown()
    assert.deepEqual(disposedKeys(harnessed), [ASSISTANT_KEY, TOOL_KEY, CONTEXT_KEY])
  })
})
