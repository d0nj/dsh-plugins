import type { ReactApi } from './assistant.js'

export type IconShape = 'spin' | 'beat' | 'check' | 'cross' | 'dot' | 'chevron' | 'layers'

const STROKE = {
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 2,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
} as const

const CIRCUMFERENCE = 2 * Math.PI * 6

function shapeOf(React: ReactApi, shape: IconShape): unknown {
  const h = React.createElement
  if (shape === 'spin') {
    return [
      h('circle', { key: 'track', className: 'd0nj-spin-track', cx: 8, cy: 8, r: 6, ...STROKE }),
      h('circle', {
        key: 'arc',
        className: 'd0nj-spin-arc',
        cx: 8,
        cy: 8,
        r: 6,
        strokeDasharray: (CIRCUMFERENCE / 4).toFixed(1) + ' ' + CIRCUMFERENCE.toFixed(1),
        ...STROKE,
      }),
    ]
  }
  if (shape === 'beat') {
    return h('circle', { className: 'd0nj-beat-dot', cx: 8, cy: 8, r: 4, fill: 'currentColor' })
  }
  if (shape === 'dot') {
    return h('circle', { className: 'd0nj-dot-fill', cx: 8, cy: 8, r: 2.6, fill: 'currentColor' })
  }
  if (shape === 'chevron') {
    return h('path', { d: 'M4 6.25 8 10.25 12 6.25', ...STROKE })
  }
  if (shape === 'layers') {
    return h('path', { d: 'M8 2.6 2.3 5.6 8 8.6 13.7 5.6 8 2.6ZM2.3 9.1 8 12.1 13.7 9.1', ...STROKE })
  }
  if (shape === 'cross') {
    return h('path', { d: 'M5.2 5.2 10.8 10.8M10.8 5.2 5.2 10.8', ...STROKE })
  }
  return h('path', { d: 'M3.6 8.4 6.6 11.4 12.4 4.9', ...STROKE })
}

export function renderGlyph(
  React: ReactApi,
  shape: IconShape,
  props: Record<string, unknown>,
): unknown {
  return React.createElement(
    'svg',
    {
      'aria-hidden': 'true',
      focusable: 'false',
      viewBox: '0 0 16 16',
      width: '1em',
      height: '1em',
      ...props,
    },
    shapeOf(React, shape),
  )
}
