import { spawnSync } from 'node:child_process';
import { copyFileSync, createReadStream, existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const packageRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = join(packageRoot, '..', '..');
const manifest = join(repoRoot, 'Cargo.toml');
const artifact =
  process.platform === 'win32' ? 'dsh_natives.dll' : process.platform === 'darwin' ? 'libdsh_natives.dylib' : 'libdsh_natives.so';
const built = join(repoRoot, 'target', 'release', artifact);

const cmakeDirs = ['C:/Program Files/CMake/bin', '/usr/local/bin', '/opt/homebrew/bin'].filter((dir) => existsSync(dir));
const env = {
  ...process.env,
  ...(cmakeDirs.length === 0 ? {} : { PATH: `${cmakeDirs.join(process.platform === 'win32' ? ';' : ':')}${process.platform === 'win32' ? ';' : ':'}${process.env.PATH ?? ''}` }),
};

const features = process.env.DSH_NATIVE_WASM === '1' ? ['--features', 'wasm-grammars'] : [];
const build = spawnSync('cargo', ['build', '--release', '--manifest-path', manifest, '-p', 'dsh-natives', ...features], {
  stdio: 'inherit',
  cwd: repoRoot,
  env,
});
if (build.error !== undefined) {
  console.error(`dsh-native-tools: cargo is required to build the addon (${build.error.message}).`);
  process.exit(1);
}
if (build.status !== 0) process.exit(build.status ?? 1);

if (!existsSync(built)) {
  console.error(`dsh-native-tools: cargo produced no artifact at ${built}.`);
  process.exit(1);
}

const digest = (path) =>
  new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    createReadStream(path)
      .on('data', (chunk) => hash.update(chunk))
      .on('error', reject)
      .on('end', () => resolve(hash.digest('hex')));
  });

const outDir = join(packageRoot, 'native');
mkdirSync(outDir, { recursive: true });
const prefix = `dsh-natives.${process.platform}-${process.arch}`;
const stamp = (await digest(built)).slice(0, 12);
const target = join(outDir, `${prefix}.${stamp}.node`);

const pruneStale = () => {
  for (const name of readdirSync(outDir)) {
    if (!name.startsWith(prefix) || !name.endsWith('.node') || name.endsWith(`${stamp}.node`)) continue;
    const stale = join(outDir, name);
    try {
      rmSync(stale);
    } catch (error) {
      console.warn(`dsh-native-tools: could not remove ${stale}: ${error.message}`);
    }
  }
};

if (existsSync(target)) {
  console.log(`dsh-native-tools: ${prefix}.${stamp}.node already built`);
  pruneStale();
  process.exit(0);
}

copyFileSync(built, target);
pruneStale();

console.log(`dsh-native-tools: addon written to native/${prefix}.${stamp}.node`);
