import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { Config, programConfig, resolveSettings } from './config.js'
import type { PluginConfig } from './config.js'
import { DEFAULT_SUB_CALL_TIMEOUT_MS, resolveSubCallDeadline } from './dispatch.js'

function resolve(overrides: Record<string, unknown> = {}): { settings: ReturnType<typeof resolveSettings>; warnings: string[] } {
  const warnings: string[] = []
  const settings = resolveSettings(Config(overrides), { warn: message => warnings.push(message) })
  return { settings, warnings }
}

describe('Config', () => {
  it('defaults to the hybrid catalog', () => {
    assert.equal(Config({}).mode, 'hybrid')
  })

  it('keeps direct by default to tools the codemode preset mounts', () => {
    assert.deepEqual(Config({}).direct, ['ask_user_question', 'skill', 'subagent', 'subagent_fork'])
  })

  it('keeps the per-subcall deadline numeric, where zero disables it', () => {
    assert.equal(DEFAULT_SUB_CALL_TIMEOUT_MS, 60_000)
    assert.equal(Config({}).subCallTimeoutMs, DEFAULT_SUB_CALL_TIMEOUT_MS)
    assert.equal(Config({ subCallTimeoutMs: 0 }).subCallTimeoutMs, 0)
  })

  it('rejects a null deadline in the public input type', () => {
    // @ts-expect-error `subCallTimeoutMs` is numeric; only 0 disables the per-call deadline
    const untyped: Partial<PluginConfig> = { subCallTimeoutMs: null }
    assert.equal(resolveSettings(Config(untyped), { warn: () => {} }).subCallTimeoutMs, DEFAULT_SUB_CALL_TIMEOUT_MS)
  })
})

describe('resolveSettings', () => {
  it('drops run_code from direct and warns', () => {
    const { settings, warnings } = resolve({ direct: ['run_code', 'skill'] })
    assert.deepEqual(settings.direct, ['skill'])
    assert.match(warnings.join('\n'), /`run_code` cannot be listed in direct/)
  })

  it('lets the exclusion win over pinned and warns', () => {
    const { settings, warnings } = resolve({ pinned: ['read', 'grep'], exclude: ['read'] })
    assert.deepEqual(settings.pinned, ['grep'])
    assert.match(warnings.join('\n'), /pinned tool "read" is also excluded; the exclusion wins\./)
  })

  it('lets direct win over exclude and warns', () => {
    const { settings, warnings } = resolve({ direct: ['read'], exclude: ['read'] })
    assert.deepEqual(settings.direct, ['read'])
    assert.deepEqual(settings.exclude, [])
    assert.match(warnings.join('\n'), /direct tool "read" is also excluded; direct wins, so programs may still call it\./)
  })

  it('warns that pinned has no effect in search mode', () => {
    const { settings, warnings } = resolve({ mode: 'search', pinned: ['read'] })
    assert.deepEqual(settings.pinned, ['read'])
    assert.match(warnings.join('\n'), /pinned tools are ignored in search mode/)
  })

  it('deduplicates lists', () => {
    const { settings } = resolve({ direct: ['skill', 'skill'], pinned: ['read', 'read'], exclude: ['grep', 'grep'] })
    assert.deepEqual(settings.direct, ['skill'])
    assert.deepEqual(settings.pinned, ['read'])
    assert.deepEqual(settings.exclude, ['grep'])
  })

  it('forwards a configured per-subcall deadline', () => {
    const { settings, warnings } = resolve({ subCallTimeoutMs: 5_000 })
    assert.equal(settings.subCallTimeoutMs, 5_000)
    assert.deepEqual(warnings, [])
  })

  it('disables the per-subcall deadline when it is zero', () => {
    const { settings, warnings } = resolve({ subCallTimeoutMs: 0 })
    assert.equal(settings.subCallTimeoutMs, null)
    assert.equal(resolveSubCallDeadline(settings.subCallTimeoutMs, 120_000), null)
    assert.deepEqual(warnings, [])
  })

  it('keeps the disabled deadline out of the program config', () => {
    const { settings } = resolve({ subCallTimeoutMs: 0 })
    assert.equal(programConfig(settings).subCallTimeoutMs, 0)
  })

  it('warns and falls back when the per-subcall deadline is negative', () => {
    const warnings: string[] = []
    const settings = resolveSettings({ ...Config({}), subCallTimeoutMs: -1 }, { warn: message => warnings.push(message) })
    assert.equal(settings.subCallTimeoutMs, DEFAULT_SUB_CALL_TIMEOUT_MS)
    assert.match(warnings.join('\n'), /subCallTimeoutMs -1 is not a positive integer; using 60000ms\./)
  })

  it('warns and falls back when the per-subcall deadline is not an integer', () => {
    const warnings: string[] = []
    const settings = resolveSettings({ ...Config({}), subCallTimeoutMs: 1_500.5 }, { warn: message => warnings.push(message) })
    assert.equal(settings.subCallTimeoutMs, DEFAULT_SUB_CALL_TIMEOUT_MS)
    assert.match(warnings.join('\n'), /subCallTimeoutMs 1500\.5 is not a positive integer/)
  })

  it('clamps the per-subcall deadline to the program timeout', () => {
    const { settings, warnings } = resolve({ timeoutMs: 30_000, subCallTimeoutMs: 90_000 })
    assert.equal(settings.subCallTimeoutMs, 30_000)
    assert.deepEqual(warnings, [])
  })
})
