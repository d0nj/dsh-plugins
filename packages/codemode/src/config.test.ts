import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { Config, INTERACTION_TOOLS, PRESETS, PRESET_IDS, isPresetId, programConfig, resolveSettings } from './config.js'
import type { PluginConfig } from './config.js'
import { DEFAULT_SUB_CALL_TIMEOUT_MS, resolveSubCallDeadline } from './dispatch.js'

function resolve(config: Partial<PluginConfig> = {}): { settings: ReturnType<typeof resolveSettings>; warnings: string[] } {
  const warnings: string[] = []
  const settings = resolveSettings(Config(config), { warn: message => warnings.push(message) }, config)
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

  it('refuses ambient access by default', () => {
    assert.equal(Config({}).allowAmbientAccess, false)
    assert.equal(Config({ allowAmbientAccess: true }).allowAmbientAccess, true)
  })
})

describe('PRESETS', () => {
  it('resolves balanced to the previous defaults exactly', () => {
    const { settings, warnings } = resolve({ preset: 'balanced' })
    assert.deepEqual(warnings, [])
    assert.deepEqual(settings, {
      preset: 'balanced',
      mode: 'hybrid',
      pinned: [],
      direct: ['ask_user_question', 'skill', 'subagent', 'subagent_fork'],
      exclude: [],
      maxInlineBytes: 24_000,
      maxResultChars: 50_000,
      maxProgramChars: 65_536,
      timeoutMs: 120_000,
      subCallTimeoutMs: 60_000,
      maxSubCallsPerMinute: 1_024,
      maxParallelSubCalls: 10,
      allowAmbientAccess: false,
    })
  })

  it('leaves explicit routing alone under balanced', () => {
    const { settings, warnings } = resolve({ preset: 'balanced', mode: 'search', direct: ['read'], pinned: ['grep'] })
    assert.deepEqual(warnings, ['pinned tools are ignored in search mode: no signature is inlined.'])
    assert.equal(settings.mode, 'search')
    assert.deepEqual(settings.direct, ['read'])
    assert.deepEqual(settings.pinned, ['grep'])
  })

  it('resolves all to inlined rendering, no pinned tools, and the interaction direct set', () => {
    const { settings, warnings } = resolve({ preset: 'all' })
    assert.deepEqual(warnings, [])
    assert.equal(settings.mode, 'full')
    assert.deepEqual(settings.pinned, [])
    assert.deepEqual(settings.direct, [...INTERACTION_TOOLS])
  })

  it('warns only for keys the user supplied, not for schema-filled defaults', () => {
    const cases: readonly { config: Partial<PluginConfig>; warnings: string[] }[] = [
      { config: { preset: 'all' }, warnings: [] },
      { config: { preset: 'all', mode: 'hybrid' }, warnings: ['preset "all" supersedes mode "hybrid"; the preset wins.'] },
      { config: { preset: 'all', mode: 'full' }, warnings: [] },
      { config: { preset: 'all', mode: 'search' }, warnings: ['preset "all" supersedes mode "search"; the preset wins.'] },
    ]
    for (const { config, warnings } of cases) {
      assert.deepEqual(resolve(config).warnings, warnings, JSON.stringify(config))
    }
  })

  it('treats schema-filled values as supplied when the raw config is omitted', () => {
    const warnings: string[] = []
    const settings = resolveSettings(Config({ preset: 'all' }), { warn: message => warnings.push(message) })
    assert.equal(settings.mode, 'full')
    assert.deepEqual(warnings, ['preset "all" supersedes mode "hybrid"; the preset wins.'])
  })

  it('warns exactly when the supplied mode differs from the preset', () => {
    const cases = [
      ['all', 'hybrid', ['preset "all" supersedes mode "hybrid"; the preset wins.']],
      ['all', 'full', []],
      ['balanced', 'hybrid', []],
      ['balanced', 'full', []],
    ] as const
    for (const [preset, mode, expected] of cases) {
      assert.deepEqual(resolve({ preset, mode }).warnings, [...expected], `${preset}/${mode}`)
    }
  })

  it('warns once per key the all preset supersedes', () => {
    const warnings: string[] = []
    const settings = resolveSettings(Config({ preset: 'all', mode: 'search', direct: ['read'], pinned: ['grep'] }), { warn: message => warnings.push(message) })
    assert.equal(settings.mode, 'full')
    assert.deepEqual(settings.direct, [...INTERACTION_TOOLS])
    assert.deepEqual(settings.pinned, [])
    assert.deepEqual(warnings, [
      'preset "all" supersedes mode "search"; the preset wins.',
      'preset "all" supersedes direct ["read"]; the preset wins.',
      'preset "all" supersedes pinned ["grep"]; the preset wins.',
    ])
  })

  it('treats a reordered direct list as the default', () => {
    const { settings, warnings } = resolve({ preset: 'all', mode: 'full', direct: ['subagent_fork', 'subagent', 'skill', 'ask_user_question'] })
    assert.deepEqual(warnings, [])
    assert.deepEqual(settings.direct, [...INTERACTION_TOOLS])
  })

  it('treats a duplicated direct list as the default', () => {
    const { settings, warnings } = resolve({ preset: 'all', mode: 'full', direct: ['subagent_fork', 'subagent_fork', 'skill', 'ask_user_question', 'subagent'] })
    assert.deepEqual(warnings, [])
    assert.deepEqual(settings.direct, [...INTERACTION_TOOLS])
  })

  it('warns for direct and pinned only when their sets differ from the preset', () => {
    const same = resolve({ preset: 'all', mode: 'full', direct: [...INTERACTION_TOOLS], pinned: [] })
    assert.deepEqual(same.warnings, [])
    const differs = resolve({ preset: 'all', mode: 'full', direct: ['skill'], pinned: ['grep'] })
    assert.deepEqual(differs.warnings, [
      'preset "all" supersedes direct ["skill"]; the preset wins.',
      'preset "all" supersedes pinned ["grep"]; the preset wins.',
    ])
  })

  it('rejects an unknown preset id', () => {
    const overrides: Record<string, unknown> = { preset: 'everything' }
    assert.throws(() => Config(overrides))
  })

  it('keeps the id list and the guard in step with the catalog', () => {
    assert.deepEqual([...PRESET_IDS], Object.keys(PRESETS))
    for (const id of PRESET_IDS) assert.equal(isPresetId(id), true)
    assert.equal(isPresetId('everything'), false)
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

  it('carries the ambient gate through the program config', () => {
    const { settings, warnings } = resolve({ allowAmbientAccess: true })
    assert.equal(settings.allowAmbientAccess, true)
    assert.equal(programConfig(settings).allowAmbientAccess, true)
    assert.deepEqual(warnings, [])
    assert.equal(programConfig(resolve({}).settings).allowAmbientAccess, false)
  })
})
