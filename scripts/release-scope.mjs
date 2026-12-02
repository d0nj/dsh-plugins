import { spawnSync } from 'node:child_process'
import { analyzeCommits as analyzeCommitsPlugin } from '@semantic-release/commit-analyzer'
import { generateNotes as generateNotesPlugin } from '@semantic-release/release-notes-generator'

const directories = ['packages/native-tools/', 'crates/']
const files = ['Cargo.toml', 'Cargo.lock', 'rust-toolchain.toml', 'rustfmt.toml']

const touchesNativeTools = (path) =>
  directories.some((directory) => path.startsWith(directory)) || files.includes(path)

const changedFiles = (hash, cwd) => {
  const result = spawnSync(
    'git',
    ['diff-tree', '--root', '--no-commit-id', '--name-only', '-r', hash],
    { cwd, encoding: 'utf8' },
  )
  if (result.status !== 0) {
    throw new Error(`git diff-tree ${hash} failed: ${(result.stderr ?? '').trim()}`)
  }
  return result.stdout.split('\n').filter(Boolean)
}

const scopedContext = (context) => ({
  ...context,
  commits: context.commits.filter((commit) => changedFiles(commit.hash, context.cwd).some(touchesNativeTools)),
})

export function analyzeCommits(pluginConfig, context) {
  return analyzeCommitsPlugin(pluginConfig, scopedContext(context))
}

export function generateNotes(pluginConfig, context) {
  return generateNotesPlugin(pluginConfig, scopedContext(context))
}
