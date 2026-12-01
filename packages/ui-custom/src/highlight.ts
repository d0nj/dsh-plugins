export type TokenKind =
  | 'plain'
  | 'comment'
  | 'string'
  | 'number'
  | 'keyword'
  | 'literal'
  | 'function'
  | 'property'
  | 'type'
  | 'tag'
  | 'attribute'
  | 'operator'
  | 'heading'
  | 'variable'
  | 'punctuation'

export interface Token {
  readonly kind: TokenKind
  readonly text: string
}

export type Language =
  | 'typescript'
  | 'json'
  | 'css'
  | 'html'
  | 'markdown'
  | 'shell'
  | 'python'
  | 'rust'
  | 'go'
  | 'yaml'
  | 'toml'
  | 'sql'
  | 'clike'
  | 'java'
  | 'plain'

export interface LexerState {
  readonly blockCommentEnd: string | undefined
}

export const INITIAL_STATE: LexerState = { blockCommentEnd: undefined }

interface Dialect {
  readonly lineComments: readonly string[]
  readonly blockComment: readonly (readonly [string, string])[]
  readonly quotes: readonly string[]
  readonly keywords: ReadonlySet<string>
  readonly literals: ReadonlySet<string>
  readonly types: ReadonlySet<string>
  readonly callable: boolean
}

const set = (...words: readonly string[]): ReadonlySet<string> => new Set(words)

const SCRIPT_KEYWORDS = set(
  'abstract', 'as', 'async', 'await', 'break', 'case', 'catch', 'class', 'const', 'continue',
  'debugger', 'declare', 'default', 'delete', 'do', 'else', 'enum', 'export', 'extends', 'finally',
  'for', 'from', 'function', 'get', 'if', 'implements', 'import', 'in', 'instanceof', 'interface',
  'keyof', 'let', 'namespace', 'new', 'of', 'private', 'protected', 'public', 'readonly', 'return',
  'satisfies', 'set', 'static', 'super', 'switch', 'this', 'throw', 'try', 'type', 'typeof', 'var',
  'void', 'while', 'with', 'yield',
)

const SCRIPT_LITERALS = set('true', 'false', 'null', 'undefined', 'NaN', 'Infinity')

const SCRIPT_TYPES = set(
  'any', 'bigint', 'boolean', 'never', 'number', 'object', 'string', 'symbol', 'unknown',
  'Record', 'Promise', 'Array', 'Map', 'Set', 'Partial', 'Readonly', 'Error',
)

const SHELL_KEYWORDS = set(
  'if', 'then', 'else', 'elif', 'fi', 'for', 'while', 'until', 'do', 'done', 'case', 'esac',
  'function', 'return', 'in', 'local', 'export', 'source', 'set', 'unset', 'shift', 'exit',
  'break', 'continue',
)

const PYTHON_KEYWORDS = set(
  'and', 'as', 'assert', 'async', 'await', 'break', 'class', 'continue', 'def', 'del', 'elif',
  'else', 'except', 'finally', 'for', 'from', 'global', 'if', 'import', 'in', 'is', 'lambda',
  'nonlocal', 'not', 'or', 'pass', 'raise', 'return', 'try', 'while', 'with', 'yield',
)

const PYTHON_LITERALS = set('True', 'False', 'None', 'NotImplemented', 'Ellipsis')

const RUST_KEYWORDS = set(
  'as', 'async', 'await', 'break', 'const', 'continue', 'crate', 'dyn', 'else', 'enum', 'extern',
  'fn', 'for', 'if', 'impl', 'in', 'let', 'loop', 'match', 'mod', 'move', 'mut', 'pub', 'ref',
  'return', 'self', 'static', 'struct', 'super', 'trait', 'type', 'unsafe', 'use', 'where',
  'while', 'yield',
)

const RUST_LITERALS = set('true', 'false', 'None', 'Some', 'Ok', 'Err')

const GO_KEYWORDS = set(
  'break', 'case', 'chan', 'const', 'continue', 'default', 'defer', 'else', 'fallthrough', 'for',
  'func', 'go', 'goto', 'if', 'import', 'interface', 'map', 'package', 'range', 'return', 'select',
  'struct', 'switch', 'type', 'var',
)

const GO_LITERALS = set('true', 'false', 'nil', 'iota')

const GO_TYPES = set(
  'bool', 'byte', 'complex64', 'complex128', 'error', 'float32', 'float64', 'int', 'int8', 'int16',
  'int32', 'int64', 'rune', 'string', 'uint', 'uint8', 'uint16', 'uint32', 'uint64', 'uintptr',
)

const C_KEYWORDS = set(
  'auto', 'break', 'case', 'catch', 'class', 'const', 'continue', 'default', 'delete', 'do',
  'else', 'enum', 'for', 'goto', 'if', 'inline', 'namespace', 'new', 'private', 'protected',
  'public', 'register', 'return', 'sizeof', 'static', 'struct', 'switch', 'template', 'this',
  'throw', 'try', 'typedef', 'union', 'using', 'virtual', 'volatile', 'while',
)

const C_LITERALS = set('true', 'false', 'nullptr', 'NULL')

const C_TYPES = set(
  'bool', 'char', 'double', 'float', 'int', 'long', 'short', 'signed', 'size_t', 'uint8_t',
  'uint16_t', 'uint32_t', 'uint64_t', 'unsigned', 'void', 'wchar_t',
)

const JAVA_KEYWORDS = set(
  'abstract', 'assert', 'break', 'case', 'catch', 'class', 'const', 'continue', 'default', 'do',
  'else', 'enum', 'extends', 'final', 'finally', 'for', 'if', 'implements', 'import', 'instanceof',
  'interface', 'new', 'package', 'private', 'protected', 'public', 'return', 'static', 'super',
  'switch', 'this', 'throw', 'throws', 'try', 'var', 'while',
)

const JAVA_LITERALS = set('true', 'false', 'null')

const JAVA_TYPES = set(
  'boolean', 'byte', 'char', 'double', 'float', 'int', 'long', 'short', 'String', 'Object',
)

const SQL_KEYWORDS = set(
  'ADD', 'ALL', 'ALTER', 'AND', 'AS', 'ASC', 'BEGIN', 'BETWEEN', 'BY', 'CASE', 'CAST', 'COLUMN',
  'COMMIT', 'CREATE', 'DELETE', 'DESC', 'DISTINCT', 'DROP', 'ELSE', 'END', 'EXISTS', 'FROM',
  'GROUP', 'HAVING', 'INDEX', 'INNER', 'INSERT', 'INTO', 'JOIN', 'LEFT', 'LIKE', 'LIMIT', 'NOT',
  'OFFSET', 'ON', 'OR', 'ORDER', 'OUTER', 'PRIMARY', 'REFERENCES', 'RIGHT', 'ROLLBACK', 'SELECT',
  'SET', 'TABLE', 'THEN', 'UNIQUE', 'UPDATE', 'VALUES', 'VIEW', 'WHEN', 'WHERE',
)

const CSS_KEYWORDS = set('important', 'media', 'supports', 'keyframes', 'import', 'include', 'mixin')

const EMPTY = set()

const DIALECTS: Record<Exclude<Language, 'plain' | 'html' | 'markdown' | 'yaml'>, Dialect> = {
  typescript: { lineComments: ['//'], blockComment: [['/*', '*/']], quotes: ['"', "'", '`'], keywords: SCRIPT_KEYWORDS, literals: SCRIPT_LITERALS, types: SCRIPT_TYPES, callable: true },
  json: { lineComments: ['//'], blockComment: [['/*', '*/']], quotes: ['"', "'"], keywords: EMPTY, literals: set('true', 'false', 'null'), types: EMPTY, callable: false },
  css: { lineComments: [], blockComment: [['/*', '*/']], quotes: ['"', "'"], keywords: CSS_KEYWORDS, literals: EMPTY, types: EMPTY, callable: false },
  shell: { lineComments: ['#'], blockComment: [], quotes: ['"', "'", '`'], keywords: SHELL_KEYWORDS, literals: EMPTY, types: EMPTY, callable: false },
  python: { lineComments: ['#'], blockComment: [], quotes: ['"', "'"], keywords: PYTHON_KEYWORDS, literals: PYTHON_LITERALS, types: EMPTY, callable: true },
  rust: { lineComments: ['//'], blockComment: [['/*', '*/']], quotes: ['"'], keywords: RUST_KEYWORDS, literals: RUST_LITERALS, types: EMPTY, callable: true },
  go: { lineComments: ['//'], blockComment: [['/*', '*/']], quotes: ['"', '`'], keywords: GO_KEYWORDS, literals: GO_LITERALS, types: GO_TYPES, callable: true },
  toml: { lineComments: ['#'], blockComment: [], quotes: ['"', "'"], keywords: EMPTY, literals: set('true', 'false'), types: EMPTY, callable: false },
  sql: { lineComments: ['--'], blockComment: [['/*', '*/']], quotes: ["'", '"'], keywords: SQL_KEYWORDS, literals: set('NULL', 'TRUE', 'FALSE'), types: EMPTY, callable: false },
  clike: { lineComments: ['//'], blockComment: [['/*', '*/']], quotes: ['"', "'"], keywords: C_KEYWORDS, literals: C_LITERALS, types: C_TYPES, callable: true },
  java: { lineComments: ['//'], blockComment: [['/*', '*/']], quotes: ['"', "'"], keywords: JAVA_KEYWORDS, literals: JAVA_LITERALS, types: JAVA_TYPES, callable: true },
}

const EXTENSIONS: Record<string, Language> = {
  ts: 'typescript', tsx: 'typescript', mts: 'typescript', cts: 'typescript',
  js: 'typescript', jsx: 'typescript', mjs: 'typescript', cjs: 'typescript',
  json: 'json', jsonc: 'json',
  css: 'css', scss: 'css', less: 'css', sass: 'css',
  html: 'html', htm: 'html', vue: 'html', svelte: 'html',
  md: 'markdown', mdx: 'markdown', markdown: 'markdown',
  sh: 'shell', bash: 'shell', zsh: 'shell', fish: 'shell', ps1: 'shell', psm1: 'shell',
  py: 'python', pyi: 'python',
  rs: 'rust',
  go: 'go',
  yml: 'yaml', yaml: 'yaml',
  toml: 'toml', ini: 'toml', cfg: 'toml', conf: 'toml',
  sql: 'sql',
  c: 'clike', h: 'clike', cc: 'clike', cpp: 'clike', cxx: 'clike', hpp: 'clike', cs: 'clike',
  java: 'java', kt: 'java', swift: 'java',
}

const SCRIPT_SHELL_FILES = set('dockerfile', 'makefile', '.gitignore', '.env')

export function languageForPath(path: string): Language {
  const lowered = path.trim().toLowerCase()
  const base = lowered.split(/[\\/]/u).pop() ?? ''
  if (SCRIPT_SHELL_FILES.has(base)) return 'shell'
  const dot = base.lastIndexOf('.')
  if (dot < 0) return 'plain'
  return EXTENSIONS[base.slice(dot + 1)] ?? 'plain'
}

const IDENT = /[A-Za-z_$][\w$]*/y
const NUMBER = /(?:0[xXbBoO][\da-fA-F_]+|\d[\d_]*(?:\.\d+)?(?:[eE][+-]?\d+)?)/y
const SPACE = /\s+/y
const YAML_KEY = /[A-Za-z_$][\w$.-]*(?=\s*:)/y
const YAML_COLON = /\s*:/y
const MARKUP_ATTRIBUTE = /[A-Za-z_:][\w:.-]*/y
const OPERATOR = /=>|[=+\-*/%<>!&|^~?:]/u
const MARKDOWN_HEADING = /^ {0,3}#{1,6} /u
const MARKDOWN_FENCE = /^\s*(?:```|~~~)/u
const MARKDOWN_LINK = /\[([^\]]*)\]\(([^)]*)\)/y
const MARKDOWN_EMPHASIS = /[*_]{1,3}[^*_\s][^*_]*[*_]{1,3}/y

function stickyMatch(pattern: RegExp, line: string, index: number): RegExpExecArray | undefined {
  pattern.lastIndex = index
  return pattern.exec(line) ?? undefined
}

function readString(line: string, index: number, quote: string): number {
  let cursor = index + 1
  while (cursor < line.length) {
    const char = line[cursor]
    if (char === '\\') {
      cursor += 2
      continue
    }
    if (char === quote) return cursor + 1
    cursor += 1
  }
  return line.length
}

function classifyWord(word: string, dialect: Dialect, next: string): TokenKind {
  if (dialect.keywords.has(word)) return 'keyword'
  if (dialect.literals.has(word)) return 'literal'
  if (dialect.types.has(word)) return 'type'
  if (dialect.callable && next === '(') return 'function'
  return 'plain'
}

function push(tokens: Token[], kind: TokenKind, text: string): void {
  if (text === '') return
  const last = tokens[tokens.length - 1]
  if (last !== undefined && last.kind === kind) {
    tokens[tokens.length - 1] = { kind, text: last.text + text }
    return
  }
  tokens.push({ kind, text })
}

function tokenizeDialect(line: string, state: LexerState, dialect: Dialect, language: Language): { tokens: Token[]; state: LexerState } {
  const tokens: Token[] = []
  let cursor = 0
  let blockEnd = state.blockCommentEnd

  while (cursor < line.length) {
    if (blockEnd !== undefined) {
      const close = line.indexOf(blockEnd, cursor)
      if (close < 0) {
        push(tokens, 'comment', line.slice(cursor))
        return { tokens, state: { blockCommentEnd: blockEnd } }
      }
      push(tokens, 'comment', line.slice(cursor, close + blockEnd.length))
      cursor = close + blockEnd.length
      blockEnd = undefined
      continue
    }

    const rest = line.slice(cursor)
    const lineComment = dialect.lineComments.find((prefix) => rest.startsWith(prefix))
    if (lineComment !== undefined) {
      push(tokens, 'comment', rest)
      break
    }

    const block = dialect.blockComment.find(([open]) => rest.startsWith(open))
    if (block !== undefined) {
      const [open, closeToken] = block
      const close = line.indexOf(closeToken, cursor + open.length)
      if (close < 0) {
        push(tokens, 'comment', rest)
        return { tokens, state: { blockCommentEnd: closeToken } }
      }
      push(tokens, 'comment', line.slice(cursor, close + closeToken.length))
      cursor = close + closeToken.length
      continue
    }

    const char = line[cursor] ?? ''
    if (dialect.quotes.includes(char)) {
      const end = readString(line, cursor, char)
      push(tokens, 'string', line.slice(cursor, end))
      cursor = end
      continue
    }

    if (language === 'shell' && char === '$') {
      const match = stickyMatch(IDENT, line, cursor + 1)
      const end = match === undefined ? cursor + 1 : match.index + match[0].length
      push(tokens, 'variable', line.slice(cursor, end))
      cursor = end
      continue
    }

    const space = stickyMatch(SPACE, line, cursor)
    if (space !== undefined) {
      push(tokens, 'plain', space[0])
      cursor = space.index + space[0].length
      continue
    }

    const number = stickyMatch(NUMBER, line, cursor)
    if (number !== undefined) {
      push(tokens, 'number', number[0])
      cursor = number.index + number[0].length
      continue
    }

    const ident = stickyMatch(IDENT, line, cursor)
    if (ident !== undefined) {
      const word = ident[0]
      const end = ident.index + word.length
      const next = line.slice(end).trimStart()[0] ?? ''
      push(tokens, classifyWord(word, dialect, next), word)
      cursor = end
      continue
    }

    push(tokens, OPERATOR.test(char) ? 'operator' : 'plain', char)
    cursor += 1
  }

  return { tokens, state: { blockCommentEnd: undefined } }
}

function tokenizeMarkup(line: string, state: LexerState): { tokens: Token[]; state: LexerState } {
  const tokens: Token[] = []
  let cursor = 0
  let blockEnd = state.blockCommentEnd

  while (cursor < line.length) {
    if (blockEnd !== undefined) {
      const close = line.indexOf(blockEnd, cursor)
      if (close < 0) {
        push(tokens, 'comment', line.slice(cursor))
        return { tokens, state: { blockCommentEnd: blockEnd } }
      }
      push(tokens, 'comment', line.slice(cursor, close + blockEnd.length))
      cursor = close + blockEnd.length
      blockEnd = undefined
      continue
    }

    const rest = line.slice(cursor)
    if (rest.startsWith('<!--')) {
      const close = line.indexOf('-->', cursor + 4)
      if (close < 0) {
        push(tokens, 'comment', rest)
        return { tokens, state: { blockCommentEnd: '-->' } }
      }
      push(tokens, 'comment', line.slice(cursor, close + 3))
      cursor = close + 3
      continue
    }

    if (rest.startsWith('<')) {
      const open = rest.startsWith('</') ? 2 : 1
      const nameMatch = stickyMatch(IDENT, line, cursor + open)
      if (nameMatch === undefined) {
        push(tokens, 'punctuation', rest.slice(0, open))
        cursor += open
        continue
      }
      push(tokens, 'punctuation', line.slice(cursor, nameMatch.index))
      push(tokens, 'tag', nameMatch[0])
      cursor = nameMatch.index + nameMatch[0].length
      while (cursor < line.length && line[cursor] !== '>') {
        const char = line[cursor] ?? ''
        if (char === '"' || char === "'") {
          const end = readString(line, cursor, char)
          push(tokens, 'string', line.slice(cursor, end))
          cursor = end
          continue
        }
        const attr = stickyMatch(MARKUP_ATTRIBUTE, line, cursor)
        if (attr !== undefined) {
          const leading = line.slice(cursor, attr.index)
          if (leading.trim() !== '') push(tokens, 'plain', leading)
          push(tokens, 'attribute', attr[0])
          cursor = attr.index + attr[0].length
          continue
        }
        push(tokens, 'operator', char)
        cursor += 1
      }
      if (cursor < line.length) {
        push(tokens, 'punctuation', line[cursor] ?? '')
        cursor += 1
      }
      continue
    }

    push(tokens, 'plain', rest)
    break
  }

  return { tokens, state: { blockCommentEnd: undefined } }
}

function tokenizeMarkdown(line: string, state: LexerState): { tokens: Token[]; state: LexerState } {
  if (state.blockCommentEnd === 'fence') {
    if (MARKDOWN_FENCE.test(line)) return { tokens: [{ kind: 'punctuation', text: line }], state: INITIAL_STATE }
    return { tokens: line === '' ? [] : [{ kind: 'string', text: line }], state }
  }
  if (MARKDOWN_FENCE.test(line)) {
    return { tokens: [{ kind: 'punctuation', text: line }], state: { blockCommentEnd: 'fence' } }
  }
  if (MARKDOWN_HEADING.test(line)) return { tokens: [{ kind: 'heading', text: line }], state: INITIAL_STATE }

  const tokens: Token[] = []
  let cursor = 0
  while (cursor < line.length) {
    const char = line[cursor] ?? ''
    if (char === '`') {
      const close = line.indexOf('`', cursor + 1)
      const end = close < 0 ? line.length : close + 1
      push(tokens, 'string', line.slice(cursor, end))
      cursor = end
      continue
    }
    const link = stickyMatch(MARKDOWN_LINK, line, cursor)
    if (link !== undefined) {
      push(tokens, 'punctuation', '[')
      push(tokens, 'property', link[1] ?? '')
      push(tokens, 'punctuation', '](')
      push(tokens, 'string', link[2] ?? '')
      push(tokens, 'punctuation', ')')
      cursor = link.index + link[0].length
      continue
    }
    const emphasis = stickyMatch(MARKDOWN_EMPHASIS, line, cursor)
    if (emphasis !== undefined) {
      push(tokens, 'keyword', emphasis[0])
      cursor = emphasis.index + emphasis[0].length
      continue
    }
    push(tokens, 'plain', char)
    cursor += 1
  }
  return { tokens, state: INITIAL_STATE }
}

function tokenizeYaml(line: string, state: LexerState): { tokens: Token[]; state: LexerState } {
  const tokens: Token[] = []
  const trimmed = line.trimStart()
  const indent = line.length - trimmed.length
  if (indent > 0) push(tokens, 'plain', line.slice(0, indent))

  if (trimmed === '') return { tokens, state }
  if (trimmed.startsWith('#')) {
    push(tokens, 'comment', trimmed)
    return { tokens, state }
  }
  if (trimmed === '---' || trimmed === '...') {
    push(tokens, 'punctuation', trimmed)
    return { tokens, state }
  }

  let body = trimmed
  if (body.startsWith('- ') || body === '-') {
    push(tokens, 'punctuation', body === '-' ? '-' : '- ')
    body = body === '-' ? '' : body.slice(2)
    if (body === '') return { tokens, state }
  }

  const keyMatch = stickyMatch(YAML_KEY, body, 0)
  if (keyMatch !== undefined) {
    push(tokens, 'property', keyMatch[0])
    const colon = stickyMatch(YAML_COLON, body, keyMatch[0].length)
    if (colon !== undefined) {
      push(tokens, 'punctuation', colon[0])
      body = body.slice(colon.index + colon[0].length)
    } else {
      body = body.slice(keyMatch[0].length)
    }
  }

  if (body === '') return { tokens, state }
  const value = body.trimStart()
  if (value !== '') push(tokens, 'plain', body.slice(0, body.length - value.length))
  if (value.startsWith('#')) {
    push(tokens, 'comment', value)
    return { tokens, state }
  }
  const commentAt = value.indexOf(' #')
  const scalar = commentAt < 0 ? value : value.slice(0, commentAt)
  push(tokens, scalar.startsWith('"') || scalar.startsWith("'") ? 'string' : 'literal', scalar)
  if (commentAt >= 0) push(tokens, 'comment', value.slice(commentAt))
  return { tokens, state }
}

export function tokenizeLine(language: Language, line: string, state: LexerState = INITIAL_STATE): { tokens: Token[]; state: LexerState } {
  if (language === 'plain') {
    return { tokens: line === '' ? [] : [{ kind: 'plain', text: line }], state: INITIAL_STATE }
  }
  if (language === 'html') return tokenizeMarkup(line, state)
  if (language === 'markdown') return tokenizeMarkdown(line, state)
  if (language === 'yaml') return tokenizeYaml(line, state)
  return tokenizeDialect(line, state, DIALECTS[language], language)
}

export function tokenize(language: Language, text: string): Token[][] {
  let state = INITIAL_STATE
  return text.split('\n').map((line) => {
    const result = tokenizeLine(language, line, state)
    state = result.state
    return result.tokens
  })
}
