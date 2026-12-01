export const FOLLOW_SETTLE_MS = 50
export const FOLLOW_POLL_MS = 350
export const FOLLOW_IDLE_MS = 700

export type FollowOutcome = 'renew' | 'stop'

export interface Interaction {
  readonly inside: boolean
  readonly button: number | null
  readonly key: string | null
}

export function expiryWait(now: number, lastResizeAt: number, deadline: number): number {
  return Math.min(lastResizeAt + FOLLOW_SETTLE_MS, deadline) - now
}

export function interactionOutcome(interaction: Interaction): FollowOutcome {
  if (!interaction.inside) return 'stop'
  if (interaction.button === 0) return 'renew'
  if (interaction.key === 'Enter' || interaction.key === ' ') return 'renew'
  return 'stop'
}
