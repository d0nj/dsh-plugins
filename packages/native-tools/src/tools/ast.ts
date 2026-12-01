import { createHash } from 'node:crypto'

import type { Context } from '@deepseek-ai/cordis'
import type { SandboxExecutionPolicy } from '@deepseek-ai/dsh-sandbox'
import type { FileSystem, FsTarget } from '@deepseek-ai/dsh-fs'
import { defineTool, ToolArgsError, type ToolDefinition } from '@deepseek-ai/dsh-tools'

import { capMeta, groupMatches, type JsonMeta, type MatchFile } from '../format.js'
import { cancellable, loadNative, type AstMatch } from '../native.js'

export const AST_MATCH_LIMIT = 50
export const AST_MAX_FILES = 200
export const AST_MAX_REPLACEMENTS = 1000
export const AST_META_MAX_BYTES = 65536

export interface AstDeps {
  readonly ctx: Context
  readonly fs: FileSystem
  readonly workdir: (signal: AbortSignal) => Promise<string>
  readonly policy?: ((exec: { readonly agent?: unknown }) => SandboxExecutionPolicy | undefined) | undefined
  readonly timeoutMs: number
}

export interface AstGrepValue {
  matches: Array<{ path: string; lineNumber: number; line: string; meta: string[] }>
  total: number
  filesSearched: number
  unsupported: string[]
  warnings: string[]
}

export interface AstEditValue {
  preview: string
  applied: boolean
  files: Array<{ path: string; replacements: number }>
  total: number
}

const AST_MATCHES_SPILL = 'The complete result could not be saved; narrow pat, path, or include to see more.'

export function astMatchesToLines(matches: readonly AstMatch[]): MatchFile[] {
  const rows = matches.map((match) => ({
    path: match.path,
    lineNumber: match.startLine,
    line: match.meta.length === 0 ? match.text : `${match.text} (${match.meta.map((entry) => `${entry.name}=${entry.text}`).join(', ')})`,
  }))
  return groupMatches(rows)
}

export function renderAstMatches(value: AstGrepValue): string {
  if (value.total === 0) {
    const hint = value.unsupported.length === 0 ? '' : ` (${value.unsupported.length} path(s) with no supported grammar)`
    return `No matches found${hint}`
  }
  const files = groupMatches(
    value.matches.map((match) => ({ path: match.path, lineNumber: match.lineNumber, line: match.line })),
  )
  const header = value.matches.length < value.total ? `Found ${value.matches.length} of ${value.total} matches` : `Found ${value.total} ${value.total === 1 ? 'match' : 'matches'}`
  const body = files
    .map((file) => `${file.path}\n${file.matches.map((match) => `Line ${match.lineNumber}: ${match.line}`).join('\n')}`)
    .join('\n\n')
  const recovery = value.matches.length < value.total ? `\n\n(${AST_MATCHES_SPILL})` : ''
  const warnings = value.warnings.length === 0 ? '' : `\n\nWarnings:\n${value.warnings.map((warning) => `- ${warning}`).join('\n')}`
  return `${header}\n\n${body}${recovery}${warnings}`
}

export function previewToken(entries: ReadonlyArray<{ path: string; before: string }>): string {
  const hash = createHash('sha256')
  for (const entry of [...entries].sort((left, right) => left.path.localeCompare(right.path))) {
    hash.update(entry.path)
    hash.update('\u0000')
    hash.update(createHash('sha256').update(entry.before).digest('hex'))
  }
  return hash.digest('hex').slice(0, 16)
}

export function renderAstEdit(value: AstEditValue): string {
  const files = value.files.map((file) => `- ${file.path} (${file.replacements})`).join('\n')
  if (!value.applied) {
    return `Staged ${value.total} replacement(s) in ${value.files.length} file(s). Nothing was written.\n${files}\n\nApply with dry_run: false and preview: "${value.preview}".`
  }
  return `Applied ${value.total} replacement(s) in ${value.files.length} file(s).\n${files}`
}

export function astEditMeta(value: AstEditValue): JsonMeta {
  return capMeta(
    {
      shape: 'paths' as const,
      paths: value.files.map((file) => file.path),
      truncated: false,
      total: value.files.length,
    },
    AST_META_MAX_BYTES,
  )
}

export function createAstGrepTool(deps: AstDeps): ToolDefinition {
  return defineTool({
    name: 'ast_grep',
    description:
      'Search code by syntax tree instead of text. Patterns use ast-grep syntax: $A captures one node, $$$ARGS captures many, $_ matches without capturing. Faster and more precise than grep for structural questions ("every call to X with two arguments").',
    deferLoading: true,
    parameters: {
      pat: {
        type: 'string',
        required: true,
        description: 'ast-grep pattern, e.g. "console.log($A)" or "fn $NAME($$$ARGS)".',
      },
      path: { type: 'string', description: 'File or directory. Defaults to the session workspace.' },
      lang: { type: 'string', description: 'Language id, overriding extension inference (typescript, tsx, javascript, rust, python, bash, go, json, yaml, markdown).' },
      include: { type: 'string', description: 'One glob filter for candidate files, e.g. "*.ts".' },
      skip: { type: 'number', description: 'Matches to skip before returning the page. Defaults to 0.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          matches: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                path: { type: 'string', required: true },
                lineNumber: { type: 'number', required: true },
                line: { type: 'string', required: true },
                meta: { type: 'array', required: true, items: { type: 'string' } },
              },
            },
          },
          total: { type: 'number', required: true },
          filesSearched: { type: 'number', required: true },
          unsupported: { type: 'array', required: true, items: { type: 'string' } },
          warnings: { type: 'array', required: true, items: { type: 'string' } },
        },
      },
      render: (_args, value) => [{ type: 'text', text: renderAstMatches(value) }],
      presentationMeta: (_args, value) => {
        const files = astMatchesToLines(
          value.matches.map((match) => ({
            path: match.path,
            text: match.line,
            startLine: match.lineNumber,
            startColumn: 0,
            endLine: match.lineNumber,
            endColumn: 0,
            spanLines: 1,
            byteStart: 0,
            byteEnd: 0,
            meta: [],
          })),
        )
        return capMeta(
          { shape: 'matches' as const, files, truncated: value.matches.length < value.total, total: value.total },
          AST_META_MAX_BYTES,
        )
      },
    },
    timeoutMs: deps.timeoutMs,
    isConcurrencySafe: () => true,
    presentCall: (args) => ({
      card: 'generic',
      title: `ast_grep ${args.pat}${args.path === undefined ? '' : ` in ${args.path}`}`,
      kind: 'search',
      rawInput: args.pat,
    }),
    presentResult: (_args, result) => {
      if (result.isError) return undefined
      const meta = result.meta as JsonMeta | undefined
      if (meta === undefined || meta.shape !== 'matches') return undefined
      return { card: 'search', shape: 'matches', files: meta.files, truncated: meta.truncated, total: meta.total }
    },
    async execute(args, exec): Promise<AstGrepValue> {
      const pattern = args.pat
      if (pattern.trim().length === 0) throw new ToolArgsError(['pat must be a non-empty string'])
      const skip = args.skip ?? 0
      if (!Number.isInteger(skip) || skip < 0) throw new ToolArgsError(['skip must be a non-negative integer'])
      const cwd = await deps.workdir(exec.signal)
      const response = await cancellable(exec.signal, (cancel) =>
        loadNative().astGrep({
          pattern,
          cwd,
          limit: AST_MATCH_LIMIT,
          skip,
          maxFiles: AST_MAX_FILES,
          cancel,
          ...(args.path === undefined ? {} : { path: args.path }),
          ...(args.lang === undefined ? {} : { lang: args.lang }),
          ...(args.include === undefined ? {} : { include: args.include }),
        }),
      )
      return {
        matches: response.matches.map((match) => ({
          path: match.path,
          lineNumber: match.startLine,
          line: match.spanLines > 1 ? `${match.text} (${match.spanLines} lines)` : match.text,
          meta: match.meta.map((entry) => `${entry.name}=${entry.text}`),
        })),
        total: response.total,
        filesSearched: response.filesSearched,
        unsupported: response.unsupported,
        warnings: response.warnings.map((warning) => `${warning.path}: ${warning.message}`),
      }
    },
  })
}

export function createAstEditTool(deps: AstDeps): ToolDefinition {
  return defineTool({
    name: 'ast_edit',
    description:
      'Rewrite code structurally. Give an ast-grep pattern and its replacement ($A and $$$ARGS are reused from the pattern). It defaults to a dry run that writes nothing and returns a preview token; call again with dry_run: false and that token to apply, which refuses if any file changed in between.',
    deferLoading: true,
    parameters: {
      pat: { type: 'string', required: true, description: 'ast-grep pattern to find, e.g. "logger.warn($A)".' },
      out: { type: 'string', required: true, description: 'Replacement template reusing the pattern captures, e.g. "logger.info($A)".' },
      path: { type: 'string', description: 'File or directory. Defaults to the session workspace.' },
      lang: { type: 'string', description: 'Language id, overriding extension inference.' },
      include: { type: 'string', description: 'One glob filter for candidate files.' },
      dry_run: { type: 'boolean', description: 'Defaults to true. Set false with the preview token to apply.' },
      preview: { type: 'string', description: 'Token returned by the dry run. Required when dry_run is false.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          preview: { type: 'string', required: true },
          applied: { type: 'boolean', required: true },
          total: { type: 'number', required: true },
          files: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                path: { type: 'string', required: true },
                replacements: { type: 'number', required: true },
              },
            },
          },
        },
      },
      render: (_args, value) => [{ type: 'text', text: renderAstEdit(value) }],
      presentationMeta: (_args, value) => astEditMeta(value),
    },
    timeoutMs: deps.timeoutMs,
    presentCall: (args) => ({
      card: 'diff',
      title: `ast_edit ${args.pat} -> ${args.out}`,
      diffs: [{ path: args.path ?? '.', oldText: args.pat, newText: args.out }],
      locations: [{ path: args.path ?? '.' }],
    }),
    presentResult: (_args, result) => {
      if (result.isError) return undefined
      const meta = result.meta as JsonMeta | undefined
      if (meta === undefined || meta.shape !== 'paths') return undefined
      return {
        card: 'diff',
        title: 'ast_edit',
        diffs: meta.paths.map((path) => ({ path, oldText: null, newText: '' })),
      }
    },
    async execute(args, exec): Promise<AstEditValue> {
      const pattern = args.pat
      const rewrite = args.out
      if (pattern.trim().length === 0) throw new ToolArgsError(['pat must be a non-empty string'])
      if (rewrite.trim().length === 0) throw new ToolArgsError(['out must be a non-empty string'])
      const applying = args.dry_run === false
      if (applying && (args.preview === undefined || args.preview.trim().length === 0)) {
        throw new ToolArgsError(['preview is required when dry_run is false; run the dry run first'])
      }
      const cwd = await deps.workdir(exec.signal)
      const native = loadNative()
      const found = await cancellable(exec.signal, (cancel) =>
        native.astGrep({
          pattern,
          cwd,
          limit: 1,
          skip: 0,
          maxFiles: AST_MAX_FILES,
          cancel,
          ...(args.path === undefined ? {} : { path: args.path }),
          ...(args.lang === undefined ? {} : { lang: args.lang }),
          ...(args.include === undefined ? {} : { include: args.include }),
        }),
      )
      if (found.total === 0) {
        return { preview: '', applied: false, files: [], total: 0 }
      }
      const candidates = [...new Set(found.matches.map((match) => match.path))]
      const staged: Array<{ target: FsTarget; before: string; after: string; replacements: number }> = []
      for (const path of candidates) {
        const target = await deps.fs.resolve(path, { cwd, signal: exec.signal })
        const before = await deps.fs.readText(target, exec.signal)
        const rewritten = await cancellable(exec.signal, (cancel) =>
          native.astRewrite({
            text: before,
            pattern,
            rewrite,
            path,
            maxReplacements: AST_MAX_REPLACEMENTS,
            cancel,
            ...(args.lang === undefined ? {} : { lang: args.lang }),
          }),
        )
        if (rewritten.replacements > 0) staged.push({ target, before, after: rewritten.content, replacements: rewritten.replacements })
      }
      const token = previewToken(staged.map((entry) => ({ path: entry.target.displayPath, before: entry.before })))
      const files = staged.map((entry) => ({ path: entry.target.displayPath, replacements: entry.replacements }))
      const total = staged.reduce((sum, entry) => sum + entry.replacements, 0)
      if (!applying) return { preview: token, applied: false, files, total }
      if (args.preview !== token) {
        throw new ToolArgsError([`preview ${args.preview} no longer matches the tree (${token}); run the dry run again`])
      }
      for (const entry of staged) {
        const intent = await deps.ctx.waterfall('fs/write-intent', entry.target, exec, () => undefined)
        const written = await deps.fs.writeText(entry.target, entry.after, intent, exec.signal, deps.policy?.(exec))
        deps.ctx.emit('fs/observed', entry.target, { kind: 'present', version: written.version }, exec)
      }
      return { preview: token, applied: true, files, total }
    },
  })
}
