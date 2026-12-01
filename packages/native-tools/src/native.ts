import { createRequire } from 'node:module';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export interface GrepRequest {
  pattern: string;
  cwd: string;
  path?: string;
  include?: string;
  maxMatches: number;
  maxLineBytes: number;
  cancel?: number;
}

export interface GrepHit {
  path: string;
  lineNumber: number;
  line: string;
}

export interface GrepResponse {
  hits: GrepHit[];
  total: number;
}

export interface GlobRequest {
  pattern: string;
  cwd: string;
  path?: string;
  maxResults: number;
  cancel?: number;
}

export interface GlobResponse {
  paths: string[];
  total: number;
  root: string;
}

export interface ReadRequest {
  content: string;
  offset: number;
  limit: number;
  maxLineLength: number;
  maxBytes: number;
  cancel?: number;
}

export interface ReadLine {
  number: number;
  text: string;
}

export interface ReadResponse {
  lines: ReadLine[];
  totalLines: number;
}

export interface EditRequest {
  text: string;
  oldString: string;
  newString: string;
  replaceAll: boolean;
  cancel?: number;
}

export interface EditResponse {
  outcome: 'ok' | 'notFound' | 'ambiguous';
  content: string;
  replacements: number;
}

export interface AstGrepRequest {
  pattern: string;
  cwd: string;
  path?: string;
  lang?: string;
  include?: string;
  limit: number;
  skip: number;
  maxFiles: number;
  cancel?: number;
}

export interface AstMetaVariable {
  name: string;
  text: string;
}

export interface AstMatch {
  path: string;
  text: string;
  startLine: number;
  startColumn: number;
  endLine: number;
  endColumn: number;
  spanLines: number;
  byteStart: number;
  byteEnd: number;
  meta: AstMetaVariable[];
}

export interface AstWarning {
  path: string;
  message: string;
}

export interface AstGrepResponse {
  matches: AstMatch[];
  total: number;
  filesSearched: number;
  filesWithMatches: number;
  limitReached: boolean;
  truncatedFiles: boolean;
  warnings: AstWarning[];
  unsupported: string[];
}

export interface AstRewriteRequest {
  text: string;
  pattern: string;
  rewrite: string;
  lang?: string;
  path?: string;
  maxReplacements: number;
  cancel?: number;
}

export interface AstRewriteResponse {
  content: string;
  replacements: number;
}

export interface SummaryRequest {
  text: string;
  lang?: string;
  path?: string;
  minBodyLines: number;
  unfoldUntilLines: number;
  cancel?: number;
}

export interface SummarySegment {
  startLine: number;
  endLine: number;
  kind: string;
  label: string;
}

export interface SummaryResponse {
  segments: SummarySegment[];
  totalLines: number;
  elidedLines: number;
  language: string;
}

export interface GrammarStatus {
  id: string;
  installed: boolean;
}

export interface NativeSurface {
  version(): string;
  beginCall(): number;
  cancelCall(id: number): void;
  endCall(id: number): void;
  grep(request: GrepRequest): Promise<GrepResponse>;
  glob(request: GlobRequest): Promise<GlobResponse>;
  readWindow(request: ReadRequest): Promise<ReadResponse>;
  editContent(request: EditRequest): Promise<EditResponse>;
  astGrep(request: AstGrepRequest): Promise<AstGrepResponse>;
  astRewrite(request: AstRewriteRequest): Promise<AstRewriteResponse>;
  summarizeCode(request: SummaryRequest): Promise<SummaryResponse>;
  astLanguages(): string[];
  setGrammarDir(path: string): void;
  grammarDirPath(): string | null;
  grammarStatus(ids: string[]): GrammarStatus[];
  decompressZstd(data: Buffer): Buffer;
  diffHunks(before: string, after: string, context: number): DiffHunk[];
  diffChanged(before: string, after: string): boolean;
}

export interface DiffHunk {
  oldText: string | null;
  newText: string;
}

const require = createRequire(import.meta.url);

function nativeRoot(): string {
  return join(dirname(fileURLToPath(import.meta.url)), '..', 'native');
}

export function candidatePaths(platform = process.platform, arch = process.arch): string[] {
  const dir = nativeRoot();
  const prefix = `dsh-natives.${platform}-${arch}`;
  let names: string[] = [];
  try {
    names = readdirSync(dir).filter((name) => name.startsWith(prefix) && name.endsWith('.node'));
  } catch {
    return [join(dir, `${prefix}.node`)];
  }
  const ranked = names
    .map((name) => join(dir, name))
    .map((path) => ({ path, mtime: statSync(path).mtimeMs }))
    .sort((left, right) => right.mtime - left.mtime)
    .map((entry) => entry.path);
  const plain = join(dir, `${prefix}.node`);
  return ranked.length === 0 ? [plain] : ranked;
}

let cached: NativeSurface | undefined;

export function loadNative(): NativeSurface {
  if (cached !== undefined) return cached;
  const candidates = candidatePaths();
  const found = candidates.find((candidate) => existsSync(candidate));
  if (found === undefined) {
    throw new Error(
      `dsh-native-tools: no native addon for ${process.platform}-${process.arch}; looked in ${candidates.join(', ')}. Build it with "pnpm --filter @d0nj/dsh-native-tools build:native".`,
    );
  }
  cached = require(found) as NativeSurface;
  return cached;
}

export function nativeVersion(): string | undefined {
  try {
    return loadNative().version();
  } catch {
    return undefined;
  }
}

export async function cancellable<T>(
  signal: AbortSignal | undefined,
  run: (cancel: number) => Promise<T>,
): Promise<T> {
  const native = loadNative();
  const token = native.beginCall();
  const abort = (): void => native.cancelCall(token);
  signal?.addEventListener('abort', abort, { once: true });
  try {
    return await run(token);
  } finally {
    signal?.removeEventListener('abort', abort);
    native.endCall(token);
  }
}
