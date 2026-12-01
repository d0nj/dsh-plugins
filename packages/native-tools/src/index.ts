/**
 * Rust-backed replacements for the shipped file and search tools.
 *
 * The tools are registered through each agent's own context, not this row's
 * context: the shipped tool rows are mounted inside every preset, and a nearer
 * scope shadows a definition by name. Registering at the row's own scope would
 * throw `tool "grep" is already registered` instead.
 *
 * @module @d0nj/dsh-native-tools
 */
import type { Context } from '@deepseek-ai/cordis'
import '@deepseek-ai/dsh-agent'
import '@deepseek-ai/dsh-fs'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import '@deepseek-ai/dsh-tools'
import '@deepseek-ai/dsh-working-directory'
import z from '@deepseek-ai/schemastery'

import type { SandboxExecutionPolicy } from '@deepseek-ai/dsh-sandbox'

import { loadNative } from './native.js'
import { defaultGrammarDir, ensureGrammar, grammarIdForPath, GRAMMAR_BASE_URL } from './grammars.js'
import { createAstEditTool, createAstGrepTool } from './tools/ast.js'
import { createEditTool } from './tools/edit.js'
import { createGlobTool, GLOB_MAX_RESULTS } from './tools/glob.js'
import { createGrepTool, GREP_MAX_LINE_BYTES, GREP_MAX_MATCHES } from './tools/grep.js'
import { createReadTool, READ_LIMIT, READ_MAX_BYTES, READ_MAX_LINE_LENGTH } from './tools/read.js'
import { createWriteTool } from './tools/write.js'

export const name = 'native-tools'

export const inject = ['tools', 'workingDirectory', 'fs']

export const Config = z.object({
  grep: z.boolean().default(true).description('Register the Rust-backed grep tool.'),
  glob: z.boolean().default(true).description('Register the Rust-backed glob tool.'),
  read: z.boolean().default(true).description('Register the Rust-backed read tool.'),
  edit: z.boolean().default(true).description('Register the Rust-backed edit tool.'),
  write: z.boolean().default(false).description('Register the Rust-backed write tool, replacing the shipped one.'),
  astGrep: z.boolean().default(true).description('Register the deferred ast_grep structural search tool.'),
  astEdit: z.boolean().default(true).description('Register the deferred ast_edit structural rewrite tool.'),
  grepMaxMatches: z.number().default(GREP_MAX_MATCHES).description('Matches kept in the model-visible result.'),
  grepMaxLineBytes: z.number().default(GREP_MAX_LINE_BYTES).description('Per-line preview cap in UTF-8 bytes.'),
  globMaxResults: z.number().default(GLOB_MAX_RESULTS).description('Paths kept in the model-visible result.'),
  readLimit: z.number().default(READ_LIMIT).description('Maximum lines one read call may request.'),
  readMaxLineLength: z.number().default(READ_MAX_LINE_LENGTH).description('Per-line character cap in a read result.'),
  readMaxBytes: z.number().default(READ_MAX_BYTES).description('Byte budget for the lines a read call returns.'),
  readSummaryMinLines: z.number().default(200).description('Files at least this long can be read with summarize: true. Set 0 to disable summarization.'),
  readSummaryMinBodyLines: z.number().default(6).description('Function bodies at least this many lines long are elided by a summary.'),
  grammarDir: z.string().description('Directory holding on-demand WebAssembly grammars; defaults to ~/.dsh/grammars.'),
  grammarBaseUrl: z.string().description('Base URL the pinned grammar assets are downloaded from.'),
  grammarAutoDownload: z.boolean().default(true).description('Fetch a pinned WebAssembly grammar the first time a read needs one.'),
  timeoutMs: z.number().default(30_000).description('Cooperative budget per tool call, enforced through the abort signal.'),
})

export interface PluginConfig {
  grep?: boolean | undefined
  glob?: boolean | undefined
  read?: boolean | undefined
  edit?: boolean | undefined
  write?: boolean | undefined
  astGrep?: boolean | undefined
  astEdit?: boolean | undefined
  grepMaxMatches?: number | undefined
  grepMaxLineBytes?: number | undefined
  globMaxResults?: number | undefined
  readLimit?: number | undefined
  readMaxLineLength?: number | undefined
  readMaxBytes?: number | undefined
  readSummaryMinLines?: number | undefined
  readSummaryMinBodyLines?: number | undefined
  grammarDir?: string | undefined
  grammarBaseUrl?: string | undefined
  grammarAutoDownload?: boolean | undefined
  timeoutMs?: number | undefined
}

interface SandboxPolicyLike {
  resolve(request: { session?: unknown }): SandboxExecutionPolicy
}

interface ResolvedConfig {
  grep: boolean
  glob: boolean
  read: boolean
  edit: boolean
  write: boolean
  astGrep: boolean
  astEdit: boolean
  grepMaxMatches: number
  grepMaxLineBytes: number
  globMaxResults: number
  readLimit: number
  readMaxLineLength: number
  readMaxBytes: number
  readSummaryMinLines: number
  readSummaryMinBodyLines: number
  grammarDir: string | undefined
  grammarBaseUrl: string
  grammarAutoDownload: boolean
  timeoutMs: number
}

const POSITIVE_INTS = [
  'grepMaxMatches',
  'grepMaxLineBytes',
  'globMaxResults',
  'readLimit',
  'readMaxLineLength',
  'readMaxBytes',
  'readSummaryMinBodyLines',
  'timeoutMs',
] as const

export function resolveConfig(config: PluginConfig): ResolvedConfig | undefined {
  const resolved: ResolvedConfig = {
    grep: config.grep ?? true,
    glob: config.glob ?? true,
    read: config.read ?? true,
    edit: config.edit ?? true,
    write: config.write ?? false,
    astGrep: config.astGrep ?? true,
    astEdit: config.astEdit ?? true,
    grepMaxMatches: config.grepMaxMatches ?? GREP_MAX_MATCHES,
    grepMaxLineBytes: config.grepMaxLineBytes ?? GREP_MAX_LINE_BYTES,
    globMaxResults: config.globMaxResults ?? GLOB_MAX_RESULTS,
    readLimit: config.readLimit ?? READ_LIMIT,
    readMaxLineLength: config.readMaxLineLength ?? READ_MAX_LINE_LENGTH,
    readMaxBytes: config.readMaxBytes ?? READ_MAX_BYTES,
    readSummaryMinLines: config.readSummaryMinLines ?? 200,
    readSummaryMinBodyLines: config.readSummaryMinBodyLines ?? 6,
    grammarDir: config.grammarDir,
    grammarBaseUrl: config.grammarBaseUrl ?? GRAMMAR_BASE_URL,
    grammarAutoDownload: config.grammarAutoDownload ?? true,
    timeoutMs: config.timeoutMs ?? 30_000,
  }
  for (const key of POSITIVE_INTS) {
    const value = resolved[key]
    if (!Number.isInteger(value) || value < 1) return undefined
  }
  return resolved
}

export function apply(ctx: Context, config: PluginConfig): void {
  const logger = ctx.logger(name)
  const resolved = resolveConfig(config)
  if (resolved === undefined) {
    logger.error('ignoring row: every numeric setting must be a positive integer')
    return
  }

  try {
    const native = loadNative()
    logger.info('native addon %s ready', native.version())
    native.setGrammarDir(resolved.grammarDir ?? defaultGrammarDir())
    logger.info('grammar directory %s', native.grammarDirPath())
  } catch (error) {
    logger.error('native addon unavailable; the Rust tools stay unregistered: %o', error)
    return
  }

  const sandboxPolicy = ctx.get('sandboxPolicy') as SandboxPolicyLike | undefined
  const policyFor = (exec: { readonly agent?: unknown }): SandboxExecutionPolicy | undefined => {
    const agent = exec.agent as { session?: unknown } | undefined
    if (sandboxPolicy === undefined) return undefined
    return sandboxPolicy.resolve(agent === undefined ? {} : { session: agent.session })
  }

  ctx.on('agent/created', (event) => {
    const agent = event.agent
    const workdir = async (signal: AbortSignal): Promise<string> => await ctx.workingDirectory.ensure(agent, signal)
    const tools: ToolDefinition[] = []
    if (resolved.grep) {
      tools.push(
        createGrepTool({
          workdir,
          maxMatches: resolved.grepMaxMatches,
          maxLineBytes: resolved.grepMaxLineBytes,
          timeoutMs: resolved.timeoutMs,
        }),
      )
    }
    if (resolved.glob) {
      tools.push(createGlobTool({ workdir, maxResults: resolved.globMaxResults, timeoutMs: resolved.timeoutMs }))
    }
    if (resolved.read) {
      tools.push(
        createReadTool({
          ctx,
          fs: ctx.fs,
          workdir,
          caps: {
            limit: resolved.readLimit,
            maxLineLength: resolved.readMaxLineLength,
            maxBytes: resolved.readMaxBytes,
          },
          ...(resolved.readSummaryMinLines > 0
            ? { summary: { minLines: resolved.readSummaryMinLines, minBodyLines: resolved.readSummaryMinBodyLines } }
            : {}),
          ...(resolved.grammarAutoDownload
            ? {
                grammar: {
                  idForPath: grammarIdForPath,
                  ensure: async (id: string, signal: AbortSignal) =>
                    await ensureGrammar(id, { signal, baseUrl: resolved.grammarBaseUrl }),
                },
              }
            : {}),
          timeoutMs: resolved.timeoutMs,
        }),
      )
    }
    if (resolved.edit) {
      tools.push(createEditTool({ ctx, fs: ctx.fs, workdir, policy: policyFor, timeoutMs: resolved.timeoutMs }))
    }
    if (resolved.write) {
      tools.push(createWriteTool({ ctx, fs: ctx.fs, workdir, policy: policyFor, timeoutMs: resolved.timeoutMs }))
    }
    if (resolved.astGrep) {
      tools.push(createAstGrepTool({ ctx, fs: ctx.fs, workdir, policy: policyFor, timeoutMs: resolved.timeoutMs }))
    }
    if (resolved.astEdit) {
      tools.push(createAstEditTool({ ctx, fs: ctx.fs, workdir, policy: policyFor, timeoutMs: resolved.timeoutMs }))
    }
    for (const tool of tools) agent.ctx.tools.register(tool)
    return undefined
  })
}
