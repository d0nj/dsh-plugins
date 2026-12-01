import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { Context } from '@deepseek-ai/cordis'

import { apply, useReact } from './client/index.js'

interface Fonts {
  fontFamilies: Record<string, string>
  fontSizes: Record<string, number>
}

interface Harness {
  readonly calls: readonly string[]
  readonly fonts: Fonts
  readonly layers: readonly Record<string, { light: string; dark: string }>[]
  readonly registrations: readonly { readonly name: string; readonly key?: string }[]
  setDocument(value: unknown): void
}

function document(typography: Record<string, string | number> = {}): Record<string, unknown> {
  return {
    basePreset: 'none',
    tokens: {},
    typography: {
      textFontFamily: 'Inter',
      codeFontFamily: 'JetBrains Mono',
      terminalFontFamily: 'JetBrains Mono',
      fontSize: 14,
      codeFontSize: 12,
      terminalFontSize: 13,
      ...typography,
    },
    geometry: { radius: 8, density: 'comfortable' },
  }
}

function harness(initial: unknown): Harness {
  const calls: string[] = []
  const fonts: Fonts = {
    fontFamilies: { text: '"Inter"', code: '"JetBrains Mono"', terminal: '"JetBrains Mono"' },
    fontSizes: { text: 14, code: 12, terminal: 13 },
  }
  const listeners = new Set<() => void>()
  let value = initial
  const form = {
    getSnapshot: () => ({ value, revision: 1, writable: true }),
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    mutate: async () => true,
    set: async () => true,
  }
  const layers: Record<string, { light: string; dark: string }>[] = []
  const theme = {
    register: () => () => {},
    overrideTokens: (_source: string, tokens: Record<string, { light: string; dark: string }>) => {
      layers.push(tokens)
      return () => {}
    },
    setFontFamily: (role: string, next: string) => {
      calls.push(`family:${role}:${next}`)
      fonts.fontFamilies[role] = next
    },
    setFontSize: (role: string, px: number) => {
      calls.push(`size:${role}:${String(px)}`)
      fonts.fontSizes[role] = px
    },
    getTheme: () => fonts,
  }
  const registrations: { name: string; key?: string }[] = []
  const ctx = {
    effect: (effect: () => unknown) => effect(),
    theme,
    configForms: { get: () => form },
    slots: {
      inject: (_owner: string, register: () => () => void) => { register() },
      register: (options: { name: string; key?: string }) => {
        registrations.push(options)
        return () => {}
      },
    },
  }
  apply(ctx as unknown as Context)
  return {
    calls,
    fonts,
    layers,
    registrations,
    setDocument: (next: unknown) => {
      value = next
      for (const listener of listeners) listener()
    },
  }
}

function stubDocument(): { appended: { href: string }[]; restore: () => void } {
  const appended: { href: string }[] = []
  const scope = globalThis as unknown as {
    document?: {
      createElement: () => unknown
      head: { append: (node: { href: string }) => void }
    }
  }
  scope.document = {
    createElement: () => ({
      rel: '',
      href: '',
      dataset: {},
      addEventListener: (event: string, handler: () => void) => {
        if (event === 'load') setTimeout(handler, 0)
      },
    }),
    head: { append: (node: { href: string }) => appended.push(node) },
  }
  return { appended, restore: () => { delete scope.document } }
}

describe('client apply', () => {
  it('touches no font when the theme already matches the document', () => {
    const harnessed = harness(document())
    assert.deepEqual(harnessed.calls, [])
  })

  it('applies the document font on first load when the theme differs', () => {
    const harnessed = harness(document({ textFontFamily: 'Fira Code' }))
    assert.deepEqual(harnessed.calls, ['family:text:Fira Code'])
  })

  it('leaves typography alone when only the preset changes', () => {
    const harnessed = harness(document())
    harnessed.setDocument({ ...document(), basePreset: 'dracula' })
    assert.deepEqual(harnessed.calls, [])
  })

  it('sends the user bubble fill and radius in the override layer', () => {
    const harnessed = harness({ ...document(), basePreset: 'dracula' })
    const layer = harnessed.layers.at(-1) ?? {}
    assert.deepEqual(layer['--dsw-specific-bubble'], {
      light: 'color-mix(in srgb, #644ac9 30%, #ffffff)',
      dark: 'color-mix(in srgb, #bd93f9 30%, #21222c)',
    })
    assert.deepEqual(layer['--dsw-radius-xl'], {
      light: 'calc(20px + (var(--d0nj-radius-md, 8px) - 8px) * 1.25)',
      dark: 'calc(20px + (var(--d0nj-radius-md, 8px) - 8px) * 1.25)',
    })
  })

  it('does not clear a theme font the document leaves empty', () => {
    const harnessed = harness(document({ textFontFamily: '', codeFontFamily: '', terminalFontFamily: '' }))
    harnessed.setDocument({ ...document({ textFontFamily: '', codeFontFamily: '', terminalFontFamily: '' }), basePreset: 'nord' })
    assert.deepEqual(harnessed.calls, [])
    assert.equal(harnessed.fonts.fontFamilies.text, '"Inter"')
  })

  it('applies only the role the user changed', () => {
    const harnessed = harness(document())
    harnessed.setDocument(document({ textFontFamily: 'Fira Code' }))
    assert.deepEqual(harnessed.calls, ['family:text:Fira Code'])
  })

  it('applies a size the user changed', () => {
    const harnessed = harness(document())
    harnessed.setDocument(document({ fontSize: 18 }))
    assert.deepEqual(harnessed.calls, ['size:text:18'])
  })

  it('loads the hosted stylesheet for the families the theme restored', () => {
    const stub = stubDocument()
    try {
      harness(document({ textFontFamily: '', codeFontFamily: '', terminalFontFamily: '' }))
      const loaded = stub.appended.map((node) => node.href.replace(/^.*\/fonts\//u, '')).sort()
      assert.deepEqual(loaded, ['inter/font.css', 'jetbrains-mono/font.css'])
    } finally {
      stub.restore()
    }
  })

  it('takes over the file-mutation tool cards', () => {
    useReact({
      createElement: () => ({}),
      useState: <T,>(initial: T): [T, (next: T) => void] => [initial, () => {}],
    })
    const claimed = harness(document()).registrations
      .filter((entry) => entry.name === 'tool.call.toolview')
      .map((entry) => entry.key)
    assert.deepEqual(claimed, ['write', 'edit', 'apply_patch'])
  })
})
