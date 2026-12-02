import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import { defineTool, RUN_CODE_NAME } from '@deepseek-ai/dsh-tools'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'

import { truncateMiddle } from './limits.js'
import { describeSandbox, elideLogs, runProgram } from './program.js'
import type { ProgramDeps, RunCodeOutput } from './program.js'
import type { PtcRuntimePort } from './ptc.js'

const RUN_CODE_PREAMBLE = [
  'Run one TypeScript program that composes the tools of this agent.',
  'Takes `code`, the program body, and `description`, a short summary shown to the user.',
  'Call bound tools as `await tools.name(args)`, then return the value you need.',
  'Find a tool by what it does with `await catalog.search({ query })`: it matches tool names, descriptions, argument names and argument docs, and it reaches anything this prompt leaves out.',
  '`console.log` output comes back in `logs`.',
].join(' ')

function executionClause(retainsState: boolean | undefined): string {
  return retainsState === true
    ? 'The program resumes the agent\'s persistent session.'
    : 'The program runs in an isolated Node process under the session sandbox.'
}

export const RUN_CODE_DESCRIPTION = `${RUN_CODE_PREAMBLE} ${executionClause(false)}`

const DESCRIPTION_PARAMETER_DESCRIPTION = 'Short summary of what the program does, shown as the call title.'

const CATALOG_HINT = 'Call tools as `await tools.name(args)`; discover them with `await catalog.search({ query })`.'

export interface TransportDeps extends ProgramDeps {
  readonly maxResultChars: number
}

export function runCodeDescription(runtime: PtcRuntimePort): string {
  const instructions = runtime.executionInstructions?.trim() ?? ''
  const description = `${RUN_CODE_PREAMBLE} ${executionClause(runtime.retainsState)}`
  return instructions === '' ? description : `${description} ${instructions}`
}

export function codeParameterDescription(runtime: PtcRuntimePort): string {
  return `The program: ${programForm(runtime)}. ${CATALOG_HINT} Return the value you need, or emit output with \`console.log(...)\`.`
}

function programForm(runtime: PtcRuntimePort): string {
  switch (runtime.programFormat) {
    case 'repl': return 'TypeScript REPL statements'
    case 'script': return 'TypeScript script statements'
    default: return 'the body of an async TypeScript function'
  }
}

export function createRunCodeTransport(deps: TransportDeps): ToolDefinition {
  return defineTool({
    name: RUN_CODE_NAME,
    description: runCodeDescription(deps.runtime),
    parameters: {
      code: { type: 'string', required: true, description: codeParameterDescription(deps.runtime) },
      description: { type: 'string', required: true, description: DESCRIPTION_PARAMETER_DESCRIPTION },
      timeoutMs: { type: 'number', description: `Program timeout in milliseconds; defaults to ${deps.config.timeoutMs}.` },
    },
    isConcurrencySafe: () => deps.runtime.retainsState !== true,
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          logs: { type: 'array', required: true, items: { type: 'string' } },
          result: { type: 'json' },
          sandbox: {
            type: 'object',
            additionalProperties: false,
            properties: {
              mode: { type: 'string', required: true },
              denied: { type: 'boolean', required: true },
              enforcement: { type: 'string' },
            },
          },
        },
      },
      render: (_args, value) => renderOutput(value, deps.maxResultChars),
    },
    presentCall: args => ({ card: 'generic', title: args.description, kind: 'execute', rawInput: args.code }),
    async execute(args, exec) {
      return await runProgram(
        deps,
        { code: args.code, description: args.description, ...(args.timeoutMs === undefined ? {} : { timeoutMs: args.timeoutMs }) },
        exec,
      )
    },
  })
}

function renderOutput(value: RunCodeOutput, maxResultChars: number): ContentBlock[] {
  const blocks: ContentBlock[] = []
  if (value.logs.length > 0) blocks.push({ type: 'text', text: elideLogs(value.logs, maxResultChars) })
  if (value.result !== undefined) blocks.push({ type: 'text', text: truncateMiddle(renderJson(value.result), maxResultChars) })
  if (blocks.length === 0) blocks.push({ type: 'text', text: '(the program produced no output)' })
  if (value.sandbox !== undefined) blocks.push({ type: 'text', text: `File sandbox: ${describeSandbox(value.sandbox)}.` })
  return blocks
}

function renderJson(value: unknown): string {
  if (typeof value === 'string') return value
  return JSON.stringify(value, null, 2) ?? String(value)
}
