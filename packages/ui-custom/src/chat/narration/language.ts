export type CodeLanguage =
  | 'ts'
  | 'js'
  | 'python'
  | 'rust'
  | 'go'
  | 'java'
  | 'c'
  | 'shell'
  | 'ruby'
  | 'sql'
  | 'css'
  | 'json'
  | 'yaml'
  | 'markdown'
  | 'unknown'

export interface LanguageSpec {
  readonly keywords: ReadonlySet<string>
  readonly lineComments: readonly string[]
  readonly block: readonly [string, string] | null
  readonly quotes: readonly string[]
  readonly multiline: string | null
  readonly caseInsensitive: boolean
}

function words(source: string): ReadonlySet<string> {
  return new Set(source.split(/\s+/u).filter((word) => word.length > 0))
}

const C_FAMILY = words(
  'abstract as assert async await break case catch class const continue debugger default delete do ' +
    'else enum export extends false finally for from function get if implements import in instanceof ' +
    'interface let new null of package private protected public readonly return set static super switch ' +
    'this throw true try typeof undefined var void while with yield',
)

const TYPESCRIPT = words(
  'abstract as asserts bigint boolean declare enum implements infer interface is keyof namespace never number ' +
    'object override private protected public readonly satisfies string symbol type unique unknown',
)

const PYTHON = words(
  'and as assert async await break class continue def del elif else except finally for from global if ' +
    'import in is lambda match case none nonlocal not or pass raise return self true try while with yield ' +
    'None True False Self',
)

const RUST = words(
  'as async await box break const continue crate dyn else enum extern false fn for if impl in let loop ' +
    'match mod move mut pub ref return self static struct super trait true type unsafe use where while',
)

const GO = words(
  'break case chan const continue default defer else fallthrough for func go goto if import interface ' +
    'map nil package range return select struct switch true false type var iota',
)

const JAVA = words(
  'abstract assert boolean break byte case catch char class const continue default do double else enum ' +
    'extends false final finally float for goto if implements import instanceof int interface long native ' +
    'new null package private protected public return short static strictfp super switch synchronized this ' +
    'throw throws transient true try void volatile while var record sealed permits',
)

const C = words(
  'auto break case char const continue default do double else enum extern float for goto if inline int ' +
    'long register restrict return short signed sizeof static struct switch typedef union unsigned void ' +
    'volatile while define include ifdef ifndef endif pragma',
)

const SHELL = words(
  'if then else elif fi for in do done while until case esac function return local export readonly declare ' +
    'unset shift set source alias unalias echo cd exit trap wait eval exec test break continue true false ' +
    'sudo read printf',
)

const RUBY = words(
  'alias and begin break case class def defined do else elsif end ensure for if in module next nil not or ' +
    'redo rescue retry return self super then true false undef unless until when while yield require require_relative',
)

const SQL = words(
  'select from where insert into values update set delete create alter drop table index view join inner left ' +
    'right outer full cross on group by order having limit offset union all distinct as and or not null is in ' +
    'exists case when then else end primary key foreign references default unique constraint with returning ' +
    'begin commit rollback transaction asc desc',
)

const JSON_WORDS = words('true false null')

const YAML_WORDS = words('true false null yes no on off')

const COMMON = C_FAMILY

const SPECS: Readonly<Record<Exclude<CodeLanguage, 'ts' | 'js'>, LanguageSpec>> = {
  python: {
    keywords: PYTHON,
    lineComments: ['#'],
    block: null,
    quotes: ['"', "'"],
    multiline: '"""',
    caseInsensitive: false,
  },
  rust: {
    keywords: RUST,
    lineComments: ['//'],
    block: ['/*', '*/'],
    quotes: ['"'],
    multiline: null,
    caseInsensitive: false,
  },
  go: {
    keywords: GO,
    lineComments: ['//'],
    block: ['/*', '*/'],
    quotes: ['"', '`'],
    multiline: null,
    caseInsensitive: false,
  },
  java: {
    keywords: JAVA,
    lineComments: ['//'],
    block: ['/*', '*/'],
    quotes: ['"', "'"],
    multiline: null,
    caseInsensitive: false,
  },
  c: {
    keywords: C,
    lineComments: ['//'],
    block: ['/*', '*/'],
    quotes: ['"', "'"],
    multiline: null,
    caseInsensitive: false,
  },
  shell: {
    keywords: SHELL,
    lineComments: ['#'],
    block: null,
    quotes: ['"', "'"],
    multiline: null,
    caseInsensitive: false,
  },
  ruby: {
    keywords: RUBY,
    lineComments: ['#'],
    block: null,
    quotes: ['"', "'"],
    multiline: null,
    caseInsensitive: false,
  },
  sql: {
    keywords: SQL,
    lineComments: ['--'],
    block: ['/*', '*/'],
    quotes: ["'", '"'],
    multiline: null,
    caseInsensitive: true,
  },
  css: {
    keywords: new Set<string>(),
    lineComments: [],
    block: ['/*', '*/'],
    quotes: ['"', "'"],
    multiline: null,
    caseInsensitive: false,
  },
  json: {
    keywords: JSON_WORDS,
    lineComments: [],
    block: null,
    quotes: ['"'],
    multiline: null,
    caseInsensitive: false,
  },
  yaml: {
    keywords: YAML_WORDS,
    lineComments: ['#'],
    block: null,
    quotes: ['"', "'"],
    multiline: null,
    caseInsensitive: false,
  },
  markdown: {
    keywords: new Set<string>(),
    lineComments: [],
    block: null,
    quotes: [],
    multiline: null,
    caseInsensitive: false,
  },
  unknown: {
    keywords: COMMON,
    lineComments: ['//', '#'],
    block: ['/*', '*/'],
    quotes: ['"', "'", '`'],
    multiline: null,
    caseInsensitive: false,
  },
}

const JS_SPEC: LanguageSpec = {
  keywords: words(
    'break case catch class const continue debugger default delete do else export extends finally for ' +
      'from function if import in instanceof let new of return set get static super switch this throw try ' +
      'typeof var void while with yield async await true false null undefined',
  ),
  lineComments: ['//'],
  block: ['/*', '*/'],
  quotes: ['"', "'"],
  multiline: '`',
  caseInsensitive: false,
}

const TS_SPEC: LanguageSpec = {
  ...JS_SPEC,
  keywords: new Set([...JS_SPEC.keywords, ...TYPESCRIPT]),
}

const EXTENSIONS: Readonly<Record<string, CodeLanguage>> = {
  ts: 'ts', tsx: 'ts', mts: 'ts', cts: 'ts',
  js: 'js', jsx: 'js', mjs: 'js', cjs: 'js',
  py: 'python', pyi: 'python', pyw: 'python',
  rs: 'rust',
  go: 'go',
  java: 'java', kt: 'java', kts: 'java', scala: 'java', cs: 'java', swift: 'java',
  c: 'c', h: 'c', cc: 'c', cpp: 'c', cxx: 'c', hpp: 'c', hh: 'c', m: 'c', mm: 'c',
  sh: 'shell', bash: 'shell', zsh: 'shell', fish: 'shell', ps1: 'shell', psm1: 'shell',
  rb: 'ruby', rake: 'ruby', gemspec: 'ruby',
  sql: 'sql',
  css: 'css', scss: 'css', sass: 'css', less: 'css',
  json: 'json', jsonc: 'json',
  yml: 'yaml', yaml: 'yaml',
  md: 'markdown', mdx: 'markdown', markdown: 'markdown',
  toml: 'unknown', ini: 'unknown', env: 'unknown',
}

export function languageOfPath(path: string): CodeLanguage {
  const base = path.replace(/\\/gu, '/').split('/').pop() ?? ''
  const dot = base.lastIndexOf('.')
  if (dot < 0 || dot === base.length - 1) return 'unknown'
  return EXTENSIONS[base.slice(dot + 1).toLowerCase()] ?? 'unknown'
}

export function specOf(language: CodeLanguage): LanguageSpec {
  if (language === 'ts') return TS_SPEC
  if (language === 'js') return JS_SPEC
  return SPECS[language]
}
