import type { Context } from '@deepseek-ai/cordis'

import { Config, resolveSettings } from './config.js'
import type { PluginConfig } from './config.js'
import { CodeModeExecutor } from './executor.js'
import { readPtcRuntime } from './ptc.js'

export const name = 'codemode'

export const inject = ['tools', 'systemPrompt', 'ptcRuntime']

export { Config }
export type { PluginConfig }

export function apply(ctx: Context, config: Partial<PluginConfig>): (() => Promise<void>) | void {
  const logger = ctx.logger(name)
  const settings = resolveSettings(Config(config), { warn: message => logger.warn(message) }, config)
  const runtime = readPtcRuntime(ctx)
  if (runtime === undefined) {
    logger.warn('no ptcRuntime service is mounted; keeping the current tool executor')
    return
  }
  try {
    return ctx.effect(() => ctx.tools.setExecutor(new CodeModeExecutor(ctx, settings, runtime)))
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    logger.warn(`could not take over tool execution: ${message}; keeping the current tool executor`)
    return
  }
}
