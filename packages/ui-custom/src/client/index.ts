/**
 * Client half: keep the theme override layer in step with the document.
 *
 * The browser half owns exactly one thing — the `ctx.theme.overrideTokens` layer
 * this plugin stacks over whatever theme is active. It re-derives that layer
 * whenever the customization document changes, so a change made in the panel
 * reaches the screen without a reload, and removing it restores whatever it
 * covered.
 *
 * Two rules matter here:
 *
 * - **One source, one layer.** `overrideTokens` allows one layer per source and
 *   a repeat call replaces it wholesale, so the plugin never leaks layers: every
 *   update re-registers under the same source id.
 * - **Both palette modes always travel together.** The resolver guarantees it, and
 *   the runtime rejects a bare string, so a half-specified token can never
 *   produce an illegible surface after a scheme switch.
 *
 * @module @d0nj/dsh-ui-custom/client
 */
import type { Context } from '@deepseek-ai/cordis'

import { DEFAULT_GEOMETRY, FONT_FAMILY_FIELDS, FONT_ROLES, FONT_SIZE_FIELDS, FONT_SIZE_RANGES, PRESETS, TOKEN_SPECS } from '../spec.js'
import { familyNames, planTypography, resolveCustomization } from '../resolve.js'
import { findHostedFont, loadHostedFont } from './hosted-fonts.js'
import { ThemeStudio } from './panel.js'
import { registerToolViews, toolViewComponent } from './toolview.js'
import { registerChat } from './chat/index.js'
import type { PanelActions, PanelState } from './panel.js'
import type { AppliedTypography, CustomizationDocument, FontApplication, Typography } from '../resolve.js'
import type { FontRole } from '../spec.js'

/** One token's value per palette mode, as ctx.theme.overrideTokens requires. */
export type ThemeTokenOverrides = Record<string, { light: string; dark: string }>

/** Layer identity; the runtime keeps one layer per source. */
export const OVERRIDE_SOURCE = 'd0nj-ui-custom'

interface ThemeSnapshotSlice {
  readonly fontFamilies?: Readonly<Record<string, string>>
  readonly fontSizes?: Readonly<Record<string, number>>
}

/**
 * The slice of the theme service this plugin uses.
 *
 * Declared structurally rather than imported as a class so the module stays
 * loadable when the theme package's internal path changes; `inject` already
 * guarantees the service exists before `apply` runs.
 */
interface ThemeService {
  register(definition: {
    id: string
    colorScheme: 'light' | 'dark'
    tokens: Record<string, string>
  }): () => void
  overrideTokens(source: string, tokens: ThemeTokenOverrides): () => void
  setFontFamily(role: FontRole, value: string): void
  setFontSize(role: FontRole, px: number): void
  getTheme(): ThemeSnapshotSlice | undefined
}

type SettingsPathOp =
  | { readonly op: 'set'; readonly path: readonly string[]; readonly value: unknown }
  | { readonly op: 'unset'; readonly path: readonly string[] }

/** The slice of the settings client this plugin uses to read and write its document. */
interface ConfigForm {
  getSnapshot(): { readonly value: unknown; readonly revision: number | undefined; readonly writable: boolean }
  subscribe(listener: () => void): () => void
  mutate(ops: readonly SettingsPathOp[]): Promise<boolean>
  set(field: string, value: unknown): Promise<boolean>
}

/** Services required before `apply` runs. */
export const inject = ['theme', 'configForms', 'slots'] as const

/**
 * The React namespace, handed in by the module envelope.
 *
 * The browser loader resolves React through its own module table, so a client
 * half cannot import it. The stamped envelope calls useReact before apply,
 * which keeps the dependency explicit instead of reading an ambient global.
 */
let ReactImpl: Parameters<typeof ThemeStudio>[0] | undefined

/**
 * Provide the React namespace to this plugin.
 * @param react - the namespace the loader resolved.
 */
export function useReact(react: Parameters<typeof ThemeStudio>[0]): void {
  ReactImpl = react
}

/**
 * Flatten a preset's per-mode tokens to the single value the `register` arm
 * expects, picking the mode that matches the preset's own base palette.
 *
 * `register` takes a flat `tokens` map rather than the two-mode shape
 * `overrideTokens` accepts, so the mapping has to happen somewhere; doing it
 * here keeps the colorScheme and the chosen values from disagreeing.
 *
 * @param preset - one shipped preset.
 * @returns the flat token map for `register`.
 */
function flatPresetTokens(preset: (typeof PRESETS)[number]): Record<string, string> {
  const tokens: Record<string, string> = {}
  for (const [name, modes] of Object.entries(preset.tokens)) {
    tokens[name] = preset.colorScheme === 'dark' ? modes.dark : modes.light
  }
  return tokens
}

/**
 * Normalize the stored value into a document.
 *
 * The settings snapshot carries the parsed namespace value, which is already
 * shaped like the config; this narrows it without trusting the transport.
 * @param value - snapshot value.
 * @returns the document to resolve.
 */
function asDocument(value: unknown): CustomizationDocument {
  const fallback: CustomizationDocument = {
    basePreset: 'none',
    tokens: {},
    typography: {
      textFontFamily: '',
      codeFontFamily: '',
      terminalFontFamily: '',
    },
    geometry: { ...DEFAULT_GEOMETRY },
  }
  if (value === null || typeof value !== 'object') return fallback
  const record = value as Record<string, unknown>
  const typography = record.typography
  const geometry = record.geometry
  return {
    basePreset: typeof record.basePreset === 'string' ? record.basePreset : 'none',
    tokens:
      record.tokens !== null && typeof record.tokens === 'object'
        ? (record.tokens as CustomizationDocument['tokens'])
        : {},
    typography: {
      ...fallback.typography,
      ...(typography !== null && typeof typography === 'object'
        ? (typography as Partial<CustomizationDocument['typography']>)
        : {}),
    },
    geometry: {
      ...fallback.geometry,
      ...(geometry !== null && typeof geometry === 'object'
        ? (geometry as Partial<CustomizationDocument['geometry']>)
        : {}),
    },
  }
}

function readTypography(theme: ThemeService): AppliedTypography {
  const snapshot = theme.getTheme()
  return {
    fontFamilies: snapshot?.fontFamilies ?? {},
    fontSizes: snapshot?.fontSizes ?? {},
  }
}

function applyTypography(theme: ThemeService, plan: readonly FontApplication[]): void {
  for (const { role, family, size } of plan) {
    if (family !== undefined) swallow(() => { theme.setFontFamily(role, family) })
    if (size !== undefined) swallow(() => { theme.setFontSize(role, size) })
  }
}

function stacksInUse(typography: Typography, applied: AppliedTypography): string[] {
  return FONT_ROLES.map((role) => {
    const requested = typography[FONT_FAMILY_FIELDS[role]].trim()
    return requested === '' ? (applied.fontFamilies[role] ?? '') : requested
  })
}

function ensureHostedFonts(stacks: readonly string[]): void {
  for (const stack of stacks) {
    for (const family of familyNames(stack)) {
      const hosted = findHostedFont(family)
      if (hosted !== undefined) void loadHostedFont(hosted)
    }
  }
}

function swallow(operation: () => void): void {
  try {
    operation()
  } catch {}
}

/**
 * Client plugin body.
 * @param ctx - client cordis context with `theme` and `configForms` injected.
 */
export function apply(ctx: Context): void {
  // A throw here fails the whole web boot (1 entry did not activate), which takes
  // the UI down for a customization plugin. Every step is therefore guarded: a
  // problem is reported once and the rest of the harness keeps working.
  try {
    applyInner(ctx)
  } catch (error) {
    reportFailure(ctx, error)
  }
}

/**
 * Report one fatal setup failure without rethrowing.
 * @param ctx - client context.
 * @param error - the failure.
 */
function reportFailure(ctx: Context, error: unknown): void {
  const message = error instanceof Error ? error.message : String(error)
  const logger = (ctx as unknown as { logger?: (name: string) => { error: (msg: string) => void } }).logger
  logger?.('ui-custom').error('ui-custom disabled: ' + message)
}

/**
 * The real client body, called under a guard by {@link apply}.
 * @param ctx - client context.
 */
function applyInner(ctx: Context): void {
  const theme = (ctx as unknown as { theme: ThemeService }).theme
  const forms = (ctx as unknown as { configForms: { get(ns: string): ConfigForm } }).configForms

  // Presets register once, as real themes, so they appear among the normal
  // choices and survive a reload even if this plugin's override layer is empty.
  for (const preset of PRESETS) {
    try {
      ctx.effect(() => theme.register({
        id: preset.id,
        colorScheme: preset.colorScheme,
        tokens: flatPresetTokens(preset),
      }))
    } catch (error) {
      // A preset id that is already taken (the built-in light/dark pair, or a
      // re-registration after HMR) must not cost the user the editor.
      reportFailure(ctx, error)
    }
  }

  const form = forms.get('ui-custom')
  let disposeLayer: (() => void) | undefined
  let appliedTypography = ''

  /**
   * Recompute the layer from the stored document.
   */
  const refresh = (): void => {
    const snapshot = form.getSnapshot()
    if (snapshot.value === undefined) return
    const document = asDocument(snapshot.value)
    const resolved = resolveCustomization(document)
    disposeLayer?.()
    disposeLayer = theme.overrideTokens(OVERRIDE_SOURCE, resolved.tokens)

    const key = JSON.stringify(document.typography)
    if (key !== appliedTypography) {
      appliedTypography = key
      applyTypography(theme, planTypography(resolved.typography, readTypography(theme)))
    }
    ensureHostedFonts(stacksInUse(resolved.typography, readTypography(theme)))
  }

  ctx.effect(() => form.subscribe(refresh))
  ctx.effect(() => () => {
    disposeLayer?.()
  })
  refresh()

  try {
    registerPanel(ctx, () => panelState(form, theme), panelActions(form, theme), form)
  } catch (error) {
    reportFailure(ctx, error)
  }

  try {
    if (ReactImpl !== undefined) {
      registerToolViews(toolSlots(ctx), toolViewComponent(ReactImpl), (mount) => { ctx.effect(mount) })
    }
  } catch (error) {
    reportFailure(ctx, error)
  }

  try {
    if (ReactImpl !== undefined) {
      registerChat(ctx, ReactImpl as unknown as Parameters<typeof registerChat>[1])
    }
  } catch (error) {
    reportFailure(ctx, error)
  }
}

interface ToolSlotRegistry {
  inject(owner: string, register: () => () => void): void
  register(options: { name: string; key: string }, component: unknown): () => void
}

function toolSlots(ctx: Context): ToolSlotRegistry {
  return (ctx as unknown as { slots: ToolSlotRegistry }).slots
}

/**
 * Register the Theme Studio page into the settings section list.
 *
 * Kept separate from `apply` so the section registration can be exercised in a
 * unit test with a stub slots service, without a browser.
 *
 * @param ctx - client context.
 * @param getState - supplies the current panel state.
 * @param actions - the reactions the panel invokes.
 */
export function registerPanel(
  ctx: Context,
  getState: () => import('./panel.js').PanelState,
  actions: import('./panel.js').PanelActions,
  settingsForm: ConfigForm,
): void {
  const slots = (ctx as unknown as {
    slots: {
      inject: (owner: string, register: () => () => void) => void
      register: (options: { name: string; id: string; order?: number; label?: () => string }, component: unknown) => () => void
    }
  }).slots
  if (ReactImpl === undefined) return
  const React = ReactImpl as Parameters<typeof ThemeStudio>[0] & {
    useEffect: (effect: () => undefined | (() => void), deps: readonly unknown[]) => void
  }

  /**
   * The slot component.
   *
   * It is a real component rather than a direct call, so hooks belong to it and a
   * settings change re-renders it. The subscription is what makes a panel write
   * visible without reopening the page: `getState()` reads the same form the
   * action just wrote, and the subscription fires when the Host echoes it back.
   *
   * @returns the Theme Studio element.
   */
  const Panel = (): unknown => {
    const [, force] = React.useState(0)
    React.useEffect(() => {
      // Re-render when the Host publishes a new section for this namespace.
      let tick = 0
      const dispose = settingsForm.subscribe(() => {
        tick += 1
        force(tick)
      })
      return dispose
    }, [])
    return ThemeStudio(React, { state: getState(), actions, presets: PRESETS })
  }

  ctx.effect(() => {
    slots.inject('settings.section', () =>
      slots.register(
        { name: 'settings.section', id: 'ui-custom', order: 11, label: () => 'Theme Studio' },
        Panel,
      ),
    )
    return () => {}
  })
}

/**
 * Read the stored customization document.
 * @param form - the settings form for this plugin's namespace.
 * @returns the document the panel edits.
 */
function readDocument(form: ConfigForm): CustomizationDocument {
  return asDocument(form.getSnapshot().value)
}

/**
 * Build the panel's state from the stored document.
 * @param form - the settings form.
 * @returns the state the panel renders.
 */
function panelState(form: ConfigForm, theme: ThemeService): PanelState {
  const document = readDocument(form)
  const resolved = resolveCustomization(document)
  const overrides = document.tokens
  return {
    basePreset: document.basePreset,
    tokens: TOKEN_SPECS.map((spec) => ({
      name: spec.name,
      label: spec.label,
      description: spec.description,
      override: overrides[spec.name],
    })),
    typography: resolved.typography,
    applied: readTypography(theme),
    geometry: document.geometry,
    warnings: resolved.warnings,
    writable: form.getSnapshot().writable,
  }
}

/**
 * Build the panel's write actions.
 * @param form - the settings form.
 * @returns the actions the panel invokes.
 */
function panelActions(form: ConfigForm, theme: ThemeService): PanelActions {
  const writePath = (path: readonly string[], value: unknown): void => {
    void form.mutate([{ op: 'set', path, value }])
  }
  return {
    setPreset: (id) => { writePath(['basePreset'], id) },
    setToken: (name, light, dark) => { writePath(['tokens', name], { light, dark }) },
    clearToken: (name) => { void form.mutate([{ op: 'unset', path: ['tokens', name] }]) },
    setFont: (role, value) => {
      writePath(['typography', FONT_FAMILY_FIELDS[role]], value)
      swallow(() => { theme.setFontFamily(role, value) })
    },
    setFontSize: (role, px) => {
      writePath(['typography', FONT_SIZE_FIELDS[role]], px)
      swallow(() => { theme.setFontSize(role, px) })
    },
    setRadius: (px) => { writePath(['geometry', 'radius'], px) },
    setDensity: (density) => { writePath(['geometry', 'density'], density) },
    resetAll: () => {
      const document = readDocument(form)
      void form.mutate([
        { op: 'set', path: ['basePreset'], value: 'none' },
        { op: 'set', path: ['tokens'], value: {} },
        { op: 'set', path: ['typography'], value: {} },
        { op: 'set', path: ['geometry'], value: { ...DEFAULT_GEOMETRY } },
      ])
      for (const role of FONT_ROLES) {
        if (document.typography[FONT_FAMILY_FIELDS[role]] !== '') {
          swallow(() => { theme.setFontFamily(role, '') })
        }
        if (document.typography[FONT_SIZE_FIELDS[role]] !== undefined) {
          swallow(() => { theme.setFontSize(role, FONT_SIZE_RANGES[role].fallback) })
        }
      }
    },
  }
}
