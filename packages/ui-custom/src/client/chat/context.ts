import type { ReactApi } from './assistant.js'
import { renderGlyph } from './icons.js'

const MAX_BODY = 20_000
const PREVIEW_LINES = 2

export interface ContextView {
  readonly role: 'inject' | 'recall'
  readonly label: string | null
  readonly form: string | null
  readonly text: string
}

function recordOf(value: unknown): Record<string, unknown> | undefined {
  if (value === null || typeof value !== 'object') return undefined
  return value as Record<string, unknown>
}

export function contextTextOf(value: unknown): string {
  if (typeof value === 'string') return value
  if (Array.isArray(value)) {
    const parts: string[] = []
    for (const entry of value) {
      const text = contextTextOf(entry)
      if (text.length > 0) parts.push(text)
    }
    return parts.join('\n')
  }
  const record = recordOf(value)
  if (record === undefined) return ''
  if (typeof record.text === 'string') return record.text
  return contextTextOf(record.content)
}

export function contextViewOf(node: unknown): ContextView | undefined {
  const wrapper = recordOf(node)
  const data = recordOf(wrapper?.data)
  if (data === undefined) return undefined
  const kind = typeof data.kind === 'string' ? data.kind : wrapper?.kind
  if (kind !== 'context') return undefined
  const producer = recordOf(data.producer)
  const label = producer?.label
  const form = data.form
  return {
    role: producer?.role === 'recall' ? 'recall' : 'inject',
    label: typeof label === 'string' && label.length > 0 ? label : null,
    form: typeof form === 'string' && form.length > 0 ? form : null,
    text: contextTextOf(data.content),
  }
}

export function previewOf(text: string, limit = PREVIEW_LINES): { shown: string; hidden: number } {
  if (text.length === 0) return { shown: '', hidden: 0 }
  const lines = text.split('\n')
  if (lines.length <= limit) return { shown: text, hidden: 0 }
  return { shown: lines.slice(0, limit).join('\n'), hidden: lines.length - limit }
}

export function createContextNarration(React: ReactApi): (props: { readonly node?: unknown }) => unknown {
  const h = React.createElement

  return function ContextNarration(props: { readonly node?: unknown }): unknown {
    const [open, setOpen] = React.useState(false)
    const view = contextViewOf(props.node)
    if (view === undefined) return null

    const lines = view.text.length === 0 ? 0 : view.text.split('\n').length
    const preview = previewOf(view.text)
    const body = open
      ? view.text.length > MAX_BODY
        ? view.text.slice(0, MAX_BODY) + '\u2026'
        : view.text
      : preview.shown

    return h(
      'div',
      { className: 'd0nj-ctx', 'data-role': view.role },
      h(
        'button',
        {
          type: 'button',
          className: 'd0nj-ctx-head',
          'aria-expanded': open,
          onClick: () => setOpen((previous) => !previous),
        },
        renderGlyph(React, 'layers', { className: 'd0nj-ctx-glyph' }),
        h(
          'span',
          { className: 'd0nj-ctx-title' },
          view.role === 'recall' ? 'context recall' : 'context injection',
        ),
        view.label === null ? null : h('span', { className: 'd0nj-ctx-label' }, view.label),
        view.form === null ? null : h('span', { className: 'd0nj-ctx-form' }, view.form),
        lines === 0
          ? null
          : h('span', { className: 'd0nj-ctx-meta' }, String(lines) + (lines === 1 ? ' line' : ' lines')),
        renderGlyph(React, 'chevron', { className: 'd0nj-ctx-chevron' }),
      ),
      body.length === 0 ? null : h('pre', { className: 'd0nj-ctx-body' }, body),
      open || preview.hidden === 0
        ? null
        : h('span', { className: 'd0nj-ctx-more' }, '\u2026 ' + String(preview.hidden) + ' more'),
    )
  }
}