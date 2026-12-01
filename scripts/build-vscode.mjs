import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(__dirname, '..');
const distDir = join(rootDir, 'dist');
const pkgPath = join(rootDir, 'package.json');
const originalPkgRaw = readFileSync(pkgPath, 'utf8');
const pkg = JSON.parse(originalPkgRaw);

const cliVersionIndex = process.argv.indexOf('--version');
const version =
  (cliVersionIndex !== -1 && process.argv[cliVersionIndex + 1]) ||
  process.env.BREEZY_VERSION ||
  pkg.version;

mkdirSync(distDir, { recursive: true });

if (version !== pkg.version) {
  const updatedPkg = { ...pkg, version };
  writeFileSync(pkgPath, JSON.stringify(updatedPkg, null, 2) + '\n', 'utf8');
}

const outputFile = join(distDir, `breezy-vscode-${version}.vsix`);
const isWindows = process.platform === 'win32';
const cmd = isWindows ? 'cmd.exe' : 'npx';
const args = isWindows
  ? ['/d', '/c', 'npx.cmd', '--yes', '@vscode/vsce', 'package', '--no-dependencies', '-o', outputFile]
  : ['--yes', '@vscode/vsce', 'package', '--no-dependencies', '-o', outputFile];

console.log(`Packaging VS Code extension v${version}...`);
let result;
try {
  result = spawnSync(cmd, args, {
    cwd: rootDir,
    stdio: 'inherit',
  });
} finally {
  if (version !== pkg.version && !process.env.CI) {
    writeFileSync(pkgPath, originalPkgRaw, 'utf8');
  }
}

if (result.error) {
  console.error(result.error);
  process.exit(1);
}
if (result.status !== 0) {
  process.exit(result.status ?? 1);
}

console.log(`Created ${outputFile}`);
