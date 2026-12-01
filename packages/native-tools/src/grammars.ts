import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, extname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { loadNative } from './native.js'

export const GRAMMAR_RELEASE = 'v1'
export const GRAMMAR_BASE_URL = `https://github.com/stencil-hq/wasm-grammars/releases/download/${GRAMMAR_RELEASE}`

export const WASM_EXTENSIONS: Record<string, string> = {
  astro: 'astro',
  rb: 'ruby',
  erb: 'ruby',
  lua: 'lua',
  php: 'php',
  swift: 'swift',
  kt: 'kotlin',
  kts: 'kotlin',
  scala: 'scala',
  sc: 'scala',
  hs: 'haskell',
  ex: 'elixir',
  exs: 'elixir',
  erl: 'erlang',
  hrl: 'erlang',
  clj: 'clojure',
  cljs: 'clojure',
  sql: 'sql',
  r: 'r',
  jl: 'julia',
  nix: 'nix',
  zig: 'zig',
  vue: 'vue',
  svelte: 'svelte',
  xml: 'xml',
  svg: 'xml',
  proto: 'protobuf',
  tf: 'hcl',
  hcl: 'hcl',
  ini: 'ini',
  mk: 'make',
  cmake: 'cmake',
  tla: 'tlaplus',
  v: 'verilog',
  sv: 'verilog',
  svh: 'verilog',
  fs: 'fortran',
  f90: 'fortran',
  cs: 'csharp',
  dart: 'dart',
  graphql: 'graphql',
  gql: 'graphql',
  ml: 'ocaml',
  mli: 'ocaml',
  odin: 'odin',
  sol: 'solidity',
  star: 'starlark',
  bzl: 'starlark',
  just: 'just',
}

export interface GrammarEntry {
  language: string
  crate: string
  version: string
  symbol: string
  file: string
  sha256: string
  size: number
}

interface GrammarManifest {
  release: string
  tree_sitter: string
  grammars: GrammarEntry[]
}

let manifestCache: GrammarManifest | undefined

export function loadManifest(): GrammarManifest {
  if (manifestCache !== undefined) return manifestCache
  const path = join(fileURLToPath(new URL('.', import.meta.url)), '..', 'grammars.json')
  manifestCache = JSON.parse(readFileSync(path, 'utf8')) as GrammarManifest
  return manifestCache
}

export function grammarEntry(id: string): GrammarEntry | undefined {
  return loadManifest().grammars.find((entry) => entry.language === id)
}

export function grammarIdForPath(path: string): string | undefined {
  const extension = extname(path).replace('.', '').toLowerCase()
  if (extension === '' || extension === basename(path)) return undefined
  return WASM_EXTENSIONS[extension]
}

export function defaultGrammarDir(): string {
  const explicit = process.env.DSH_GRAMMAR_DIR?.trim()
  return explicit !== undefined && explicit.length > 0 ? explicit : join(homedir(), '.dsh', 'grammars')
}

export function isInstalled(id: string): boolean {
  const [status] = loadNative().grammarStatus([id])
  return status?.installed === true
}

export interface EnsureGrammarResult {
  installed: boolean
  reason?: string
}

export async function ensureGrammar(
  id: string,
  options: { readonly baseUrl?: string | undefined; readonly signal?: AbortSignal | undefined; readonly fetchImpl?: typeof fetch | undefined },
): Promise<EnsureGrammarResult> {
  if (isInstalled(id)) return { installed: true }
  const entry = grammarEntry(id)
  if (entry === undefined) return { installed: false, reason: `no WebAssembly grammar is published for "${id}"` }

  const base = options.baseUrl ?? GRAMMAR_BASE_URL
  const fetchImpl = options.fetchImpl ?? fetch
  const url = `${base.replace(/\/$/, '')}/${entry.file}.zst`
  const response = await fetchImpl(url, { signal: options.signal ?? null, redirect: 'follow' })
  if (!response.ok) return { installed: false, reason: `downloading ${entry.file} returned ${response.status}` }

  const compressed = new Uint8Array(await response.arrayBuffer())
  const wasm = ((): Buffer | undefined => {
    try {
      return loadNative().decompressZstd(Buffer.from(compressed))
    } catch {
      return undefined
    }
  })()
  if (wasm === undefined) {
    return { installed: false, reason: `${entry.file} is not a zstd frame this build can decode` }
  }
  const digest = createHash('sha256').update(wasm).digest('hex')
  if (digest !== entry.sha256) {
    return { installed: false, reason: `${entry.file} hashed to ${digest}, not the pinned ${entry.sha256}` }
  }
  if (wasm.length !== entry.size) {
    return { installed: false, reason: `${entry.file} decoded to ${wasm.length} bytes, not the pinned ${entry.size}` }
  }

  const dir = loadNative().grammarDirPath() ?? defaultGrammarDir()
  mkdirSync(dir, { recursive: true })
  const target = join(dir, `${id}.wasm`)
  const staging = `${target}.${process.pid}.tmp`
  writeFileSync(staging, wasm)
  renameSync(staging, target)
  return { installed: existsSync(target) && isInstalled(id) }
}
