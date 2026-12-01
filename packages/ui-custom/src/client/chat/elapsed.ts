import { formatElapsed } from '../../chat/narration/live.js'
import type { ReactApi } from './assistant.js'

const TICK_MS = 200

const listeners = new Set<() => void>()

let timer: number | undefined

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  if (timer === undefined) {
    timer = window.setInterval(() => {
      for (const each of listeners) each()
    }, TICK_MS)
  }
  return () => {
    listeners.delete(listener)
    if (listeners.size > 0 || timer === undefined) return
    window.clearInterval(timer)
    timer = undefined
  }
}

export function createElapsedSpan(React: ReactApi): (props: { readonly startedAt: number }) => unknown {
  const h = React.createElement

  return function ElapsedSpan(props: { readonly startedAt: number }): unknown {
    const [now, setNow] = React.useState(() => Date.now())
    React.useEffect(() => subscribe(() => setNow(Date.now())), [])
    return h('span', { className: 'd0nj-elapsed' }, formatElapsed(Math.max(0, now - props.startedAt)))
  }
}
