import {
  FOLLOW_IDLE_MS,
  FOLLOW_POLL_MS,
  expiryWait,
  interactionOutcome,
} from '../../chat/narration/follow.js'
import type { Interaction } from '../../chat/narration/follow.js'

interface Registration {
  readonly element: HTMLElement
  renew(): void
  stop(): void
}

const registry = new WeakMap<HTMLElement, Registration>()

function interactionOf(event: Event, anchor: HTMLElement): Interaction {
  const inside = event.target instanceof Node && anchor.contains(event.target)
  const button = event instanceof PointerEvent ? event.button : null
  const key = event instanceof KeyboardEvent ? event.key : null
  return { inside, button, key }
}

export function followTail(scroller: HTMLElement, content: HTMLElement): () => void {
  const existing = registry.get(scroller)
  if (existing !== undefined && existing.element === content) {
    existing.renew()
    return existing.stop
  }
  existing?.stop()

  let lastResizeAt = Number.NEGATIVE_INFINITY
  let frame: number | null = null
  let timer: number | undefined
  let deadline = 0

  const apply = (): void => {
    if (!content.isConnected) return
    const drift = content.getBoundingClientRect().bottom - scroller.getBoundingClientRect().bottom
    if (drift !== 0) scroller.scrollTop += drift
  }

  const schedule = (): void => {
    if (frame !== null) return
    frame = window.requestAnimationFrame(() => {
      frame = null
      apply()
    })
  }

  const stop = (): void => {
    if (frame !== null) window.cancelAnimationFrame(frame)
    frame = null
    window.clearTimeout(timer)
    observer?.disconnect()
    controller.abort()
    registry.delete(scroller)
  }

  const checkExpiry = (): void => {
    const wait = expiryWait(performance.now(), lastResizeAt, deadline)
    if (wait > 0) {
      timer = window.setTimeout(checkExpiry, Math.ceil(wait))
      return
    }
    if (content.isConnected && document.visibilityState === 'visible') {
      renew()
      return
    }
    stop()
  }

  const renew = (): void => {
    window.clearTimeout(timer)
    deadline = performance.now() + FOLLOW_IDLE_MS
    timer = window.setTimeout(checkExpiry, FOLLOW_POLL_MS)
    schedule()
  }

  const observer =
    typeof ResizeObserver === 'undefined'
      ? null
      : new ResizeObserver(() => {
          lastResizeAt = performance.now()
          schedule()
        })
  observer?.observe(content)

  const controller = new AbortController()
  for (const type of ['wheel', 'touchmove', 'pointerdown', 'keydown']) {
    scroller.addEventListener(
      type,
      (event) => {
        const outcome = interactionOutcome(interactionOf(event, content))
        if (outcome === 'renew') renew()
        else stop()
      },
      { passive: true, signal: controller.signal },
    )
  }

  registry.set(scroller, { element: content, renew, stop })
  scroller.scrollTop = scroller.scrollHeight
  renew()
  return stop
}
