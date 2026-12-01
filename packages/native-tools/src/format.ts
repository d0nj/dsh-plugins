export interface GrepMatch {
  path: string;
  lineNumber: number;
  line: string;
}

export type MatchFile = {
  path: string;
  matches: Array<{ lineNumber: number; line: string }>;
};

export const SPILL_FALLBACK =
  'The complete result could not be saved; narrow pattern, path, or include to see more.';
export const GLOB_SPILL_FALLBACK =
  'The complete result could not be saved; narrow pattern or path to see more.';

export function groupMatches(matches: readonly GrepMatch[]): MatchFile[] {
  const files = new Map<string, MatchFile>();
  for (const match of matches) {
    const existing = files.get(match.path);
    if (existing === undefined) {
      files.set(match.path, { path: match.path, matches: [{ lineNumber: match.lineNumber, line: match.line }] });
      continue;
    }
    existing.matches.push({ lineNumber: match.lineNumber, line: match.line });
  }
  return [...files.values()];
}

export function grepHeader(kept: number, seen: number): string {
  if (kept < seen) return `Found ${kept} of ${seen} matches`;
  return `Found ${seen} ${seen === 1 ? 'match' : 'matches'}`;
}

export function grepBody(files: readonly MatchFile[]): string {
  return files
    .map((file) => `${file.path}\n${file.matches.map((match) => `Line ${match.lineNumber}: ${match.line}`).join('\n')}`)
    .join('\n\n');
}

export function formatGrep(matches: readonly GrepMatch[], seen: number, recovery: string): string {
  if (seen === 0) return 'No matches found';
  const files = groupMatches(matches);
  const header = grepHeader(matches.length, seen);
  const body = grepBody(files);
  if (matches.length < seen) return `${header}\n\n${body}\n\n(${recovery})`;
  return `${header}\n\n${body}`;
}

export function formatGlob(paths: readonly string[], total: number, recovery: string): string {
  if (total === 0) return 'No files found';
  if (paths.length >= total) return paths.join('\n');
  return `${paths.join('\n')}\n\n(Showing ${paths.length} of ${total} paths. ${recovery})`;
}

export function capMeta<T extends JsonMeta>(meta: T, maxBytes: number): T {
  if (JSON.stringify(meta).length <= maxBytes) return meta;
  if (meta.shape === 'paths') {
    const paths = meta.paths;
    let kept = paths.length;
    while (kept > 1 && Buffer.byteLength(JSON.stringify({ ...meta, paths: paths.slice(0, kept), truncated: true })) > maxBytes) {
      kept -= 1;
    }
    return { ...meta, paths: paths.slice(0, kept), truncated: true };
  }
  const files = meta.files;
  let kept = files.length;
  while (kept > 1 && Buffer.byteLength(JSON.stringify({ ...meta, files: files.slice(0, kept), truncated: true })) > maxBytes) {
    kept -= 1;
  }
  return { ...meta, files: files.slice(0, kept), truncated: true };
}

export type PathsMeta = {
  shape: 'paths';
  paths: string[];
  truncated: boolean;
  total: number;
};

export type MatchesMeta = {
  shape: 'matches';
  files: MatchFile[];
  truncated: boolean;
  total: number;
};

export type JsonMeta = PathsMeta | MatchesMeta;

export function pathsMeta(paths: readonly string[], total: number): PathsMeta {
  return { shape: 'paths', paths: [...paths], truncated: paths.length < total, total };
}

export function matchesMeta(matches: readonly GrepMatch[], seen: number): MatchesMeta {
  return { shape: 'matches', files: groupMatches(matches), truncated: matches.length < seen, total: seen };
}
