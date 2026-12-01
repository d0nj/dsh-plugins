import type { Context } from '@deepseek-ai/cordis'

import { switchesOf } from '../../chat/narration/switches.js'
import { createAssistantNarration } from './assistant.js'
import type { AssistantNodeProps, ReactApi } from './assistant.js'
import { createToolNarration } from './tool.js'
import { createContextNarration } from './context.js'
import { CSS, STYLE_ELEMENT_ID } from './style.js'

export const CHAT_SLOT = 'conversation.chat.node'

export const ASSISTANT_KEY = 'assistant-step'

export const TOOL_KEY = 'tool-call'

export const CONTEXT_KEY = 'context'

export const SHADOW_PRIORITY = -1

interface SlotOptions {
  readonly name: string
  readonly key?: string
  readonly id?: string
  readonly order?: number
  readonly priority?: number
}

interface SlotsService {
  inject(owner: string, callback: () => () => void): () => void
  register(options: SlotOptions, component: unknown): () => void
}

interface ConfigForm {
  getSnapshot(): { readonly value: unknown; readonly writable: boolean }
  subscribe(listener: () => void): () => void
}

interface ConfigFormsService {
  get(namespace: string): ConfigForm
}

export interface NarrationFlags {
  readonly liveReasoning: boolean
  readonly verboseTools: boolean
  readonly contextCards: boolean
}

const ALL_OFF: NarrationFlags = { liveReasoning: false, verboseTools: false, contextCards: false }

export function flagsOf(value: unknown): NarrationFlags {
  const switches = switchesOf(value)
  if (switches.enabled === false) return ALL_OFF
  return {
    liveReasoning: switches.liveReasoning !== false,
    verboseTools: switches.verboseTools !== false,
    contextCards: switches.contextCards !== false,
  }
}

export function installStyles(doc: Document): () => void {
  const existing = doc.getElementById(STYLE_ELEMENT_ID)
  if (existing !== null) existing.remove()
  const element = doc.createElement('style')
  element.id = STYLE_ELEMENT_ID
  element.textContent = CSS
  doc.head.appendChild(element)
  return () => {
    element.remove()
  }
}

export function registerChat(ctx: Context, ReactImpl: ReactApi): void {
  const slots = (ctx as unknown as { slots?: SlotsService }).slots
  if (slots === undefined) return
  const forms = (ctx as unknown as { configForms?: ConfigFormsService }).configForms
  const Assistant = createAssistantNarration(ReactImpl) as (props: AssistantNodeProps) => unknown
  const Tool = createToolNarration(ReactImpl) as (props: { readonly node?: unknown }) => unknown
  const ContextCard = createContextNarration(ReactImpl) as (props: { readonly node?: unknown }) => unknown

  ctx.effect(() => installStyles(document))

  let assistantMount: (() => void) | undefined
  let toolMount: (() => void) | undefined
  let contextMount: (() => void) | undefined

  const mount = (key: string, component: unknown): (() => void) =>
    slots.inject(CHAT_SLOT, () =>
      slots.register({ name: CHAT_SLOT, key, priority: SHADOW_PRIORITY }, component),
    )

  const sync = (value: unknown): void => {
    const flags = flagsOf(value)
    if (flags.liveReasoning && assistantMount === undefined) {
      assistantMount = mount(ASSISTANT_KEY, Assistant)
    } else if (!flags.liveReasoning && assistantMount !== undefined) {
      assistantMount()
      assistantMount = undefined
    }
    if (flags.verboseTools && toolMount === undefined) {
      toolMount = mount(TOOL_KEY, Tool)
    } else if (!flags.verboseTools && toolMount !== undefined) {
      toolMount()
      toolMount = undefined
    }
    if (flags.contextCards && contextMount === undefined) {
      contextMount = mount(CONTEXT_KEY, ContextCard)
    } else if (!flags.contextCards && contextMount !== undefined) {
      contextMount()
      contextMount = undefined
    }
  }

  ctx.effect(() => () => {
    assistantMount?.()
    toolMount?.()
    contextMount?.()
    assistantMount = undefined
    toolMount = undefined
    contextMount = undefined
  })

  if (forms === undefined) {
    sync(undefined)
    return
  }
  const form = forms.get('ui-custom')
  ctx.effect(() => form.subscribe(() => sync(form.getSnapshot().value)))
  sync(form.getSnapshot().value)
}
