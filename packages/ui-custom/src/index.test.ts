import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { Context } from '@deepseek-ai/cordis'

import { apply } from './index.js'
import type { PluginConfig } from './index.js'

interface RegisteredSection {
  readonly name: string
  readonly order: number
  readonly text: string
}

interface HostHarness {
  readonly sections: readonly RegisteredSection[]
  readonly injected: readonly (readonly string[])[]
  readonly ctx: unknown
  isDisposed(): boolean
}

function hostHarness(options: { readonly available?: boolean } = {}): HostHarness {
  const sections: RegisteredSection[] = []
  const injected: string[][] = []
  let disposed = false
  const scoped = {
    systemPrompt: {
      section: (section: RegisteredSection) => {
        sections.push(section)
        return () => {}
      },
    },
  }
  const ctx = {
    inject: (deps: readonly string[], callback: (inner: unknown) => unknown) => {
      injected.push([...deps])
      if (options.available !== false) callback(scoped)
      return {
        dispose: async () => {
          disposed = true
        },
      }
    },
  }
  return { sections, injected, ctx, isDisposed: () => disposed }
}

describe('narration prompt section', () => {
  it('registers the section once the systemPrompt service arrives', () => {
    const harnessed = hostHarness()
    const dispose = apply(harnessed.ctx as unknown as Context, {})
    assert.deepEqual(harnessed.injected, [['systemPrompt']])
    assert.deepEqual(harnessed.sections.map((section) => section.name), ['d0nj-narration'])
    assert.ok((harnessed.sections[0]?.text ?? '').includes('one sentence of intent'))
    dispose()
    assert.equal(harnessed.isDisposed(), true)
  })

  it('registers nothing while narration is disabled', () => {
    const harnessed = hostHarness()
    apply(harnessed.ctx as unknown as Context, { narration: { enabled: false } })
    assert.deepEqual(harnessed.injected, [])
    assert.deepEqual(harnessed.sections, [])
  })

  it('reads the disabled switch through a volatile config', () => {
    const harnessed = hostHarness()
    const config = { narration: { get: () => ({ enabled: false }) } } as unknown as PluginConfig
    apply(harnessed.ctx as unknown as Context, config)
    assert.deepEqual(harnessed.sections, [])
  })

  it('honours a flat disabled switch copied onto the row', () => {
    const harnessed = hostHarness()
    apply(harnessed.ctx as unknown as Context, { enabled: false } as unknown as PluginConfig)
    assert.deepEqual(harnessed.injected, [])
    assert.deepEqual(harnessed.sections, [])
  })

  it('keeps the concurrency rule when the intent line is off', () => {
    const harnessed = hostHarness()
    apply(harnessed.ctx as unknown as Context, { narration: { intentLine: false } })
    const text = harnessed.sections[0]?.text ?? ''
    assert.ok(text.includes('run concurrently'))
    assert.ok(!text.includes('one sentence of intent'))
  })

  it('carries the configured word budget', () => {
    const harnessed = hostHarness()
    apply(harnessed.ctx as unknown as Context, { narration: { intentWords: 12 } })
    assert.ok((harnessed.sections[0]?.text ?? '').includes('under 12 words'))
  })

  it('registers nothing when both prompt rules are off', () => {
    const harnessed = hostHarness()
    apply(harnessed.ctx as unknown as Context, { narration: { intentLine: false, parallelReads: false } })
    assert.deepEqual(harnessed.injected, [])
    assert.deepEqual(harnessed.sections, [])
  })

  it('stays inactive while the systemPrompt service is absent', () => {
    const harnessed = hostHarness({ available: false })
    assert.doesNotThrow(() => apply(harnessed.ctx as unknown as Context, {}))
    assert.deepEqual(harnessed.sections, [])
  })
})
