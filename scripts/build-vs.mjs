import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(__dirname, '..');
const vsDir = join(rootDir, 'visual-studio');
const distDir = join(rootDir, 'dist');
const cacheDir = join(rootDir, '.cache');
const converterDir = process.env.THEME_CONVERTER_DIR || join(cacheDir, 'theme-converter-for-vs');

// Stable theme GUID so Visual Studio preserves the user's selected theme across extension updates.
const STABLE_THEME_GUID = '{7d9b4e32-8a5c-4f1e-9b2d-6c4e1a8f3b50}';

const pkg = JSON.parse(readFileSync(join(rootDir, 'package.json'), 'utf8'));
const cliVersionIndex = process.argv.indexOf('--version');
const version =
  (cliVersionIndex !== -1 && process.argv[cliVersionIndex + 1]) ||
  process.env.BREEZY_VERSION ||
  pkg.version;

function run(cmd, args, options = {}) {
  console.log(`> ${cmd} ${args.join(' ')}`);
  const res = spawnSync(cmd, args, { stdio: 'inherit', ...options });
  if (res.error) {
    console.error(res.error);
    process.exit(1);
  }
  if (res.status !== 0) {
    process.exit(res.status ?? 1);
  }
}

function detectDotnetTargetFramework() {
  const res = spawnSync('dotnet', ['--list-sdks'], { encoding: 'utf8' });
  if (res.error || res.status !== 0) {
    console.error('Failed to query installed .NET SDKs via `dotnet --list-sdks`.');
    process.exit(1);
  }
  const majors = res.stdout
    .split(/\r?\n/)
    .map((line) => line.match(/^(\d+)\./)?.[1])
    .filter(Boolean)
    .map(Number)
    .filter((major) => major >= 6)
    .sort((a, b) => b - a);

  if (majors.length === 0) {
    console.error('No .NET 6+ SDK found. Please install .NET 8+ SDK.');
    process.exit(1);
  }
  return `net${majors[0]}.0`;
}

if (process.platform !== 'win32') {
  console.error('Building the Visual Studio VSIX requires Windows (Microsoft.VSSDK.BuildTools).');
  process.exit(1);
}

// 1. Ensure microsoft/theme-converter-for-vs is available
const converterProj = join(converterDir, 'ThemeConverter', 'ThemeConverter', 'ThemeConverter.csproj');
if (!existsSync(converterProj)) {
  mkdirSync(dirname(converterDir), { recursive: true });
  run('git', ['clone', '--depth', '1', 'https://github.com/microsoft/theme-converter-for-vs.git', converterDir]);
}

// 2. Build ThemeConverter against the installed .NET SDK
const tfm = detectDotnetTargetFramework();
run('dotnet', ['restore', converterProj, `-p:TargetFramework=${tfm}`]);
run('dotnet', ['build', converterProj, '-c', 'Release', `-p:TargetFramework=${tfm}`, '--no-restore']);

const converterOutDir = join(dirname(converterProj), 'bin', 'Release', tfm);
const converterExe = join(converterOutDir, 'ThemeConverter.exe');

// 3. Copy themes/breezy.json as Breezy.json so Visual Studio displays "Breezy"
const workDir = join(cacheDir, 'vs-work');
const pkgdefOutDir = join(workDir, 'out');
mkdirSync(pkgdefOutDir, { recursive: true });
const stagedThemeJson = join(workDir, 'Breezy.json');
copyFileSync(join(rootDir, 'themes', 'breezy.json'), stagedThemeJson);

// ThemeConverter reads TokenMappings.json relative to its working directory
run(converterExe, ['-i', stagedThemeJson, '-o', pkgdefOutDir], { cwd: converterOutDir });

// 4. Stabilize the generated theme GUID so upgrades never reset user selection
const rawPkgdefPath = join(pkgdefOutDir, 'Breezy.pkgdef');
let pkgdef = readFileSync(rawPkgdefPath, 'utf8');
const guidMatch = pkgdef.match(/\[\$RootKey\$\\Themes\\(\{[0-9a-fA-F-]+\})\]/);
if (!guidMatch) {
  console.error('Could not locate generated theme GUID in Breezy.pkgdef.');
  process.exit(1);
}
const generatedGuid = guidMatch[1];
pkgdef = pkgdef.split(generatedGuid).join(STABLE_THEME_GUID);
writeFileSync(join(vsDir, 'Breezy.pkgdef'), pkgdef, 'utf8');

// 5. Copy icon & license and sync manifest version
copyFileSync(join(rootDir, 'images', 'breezy.png'), join(vsDir, 'breezy.png'));
copyFileSync(join(rootDir, 'LICENSE'), join(vsDir, 'LICENSE'));

const manifestPath = join(vsDir, 'source.extension.vsixmanifest');
const originalManifest = readFileSync(manifestPath, 'utf8');
const updatedManifest = originalManifest.replace(
  /(<Identity\b[^>]*\bVersion=")[^"]+(")/,
  `$1${version}$2`,
);
if (updatedManifest !== originalManifest) {
  writeFileSync(manifestPath, updatedManifest, 'utf8');
}

// 6. Build the Visual Studio VSIX container
try {
  run('dotnet', ['build', join(vsDir, 'Breezy.csproj'), '-c', 'Release']);
} finally {
  // Keep working tree clean when building with an overridden version
  if (updatedManifest !== originalManifest && !process.env.CI) {
    writeFileSync(manifestPath, originalManifest, 'utf8');
  }
}

const builtVsix = join(vsDir, 'bin', 'Release', 'net472', 'Breezy.vsix');
if (!existsSync(builtVsix)) {
  console.error(`Expected VSIX artifact not found at ${builtVsix}`);
  process.exit(1);
}

mkdirSync(distDir, { recursive: true });
const outputVsix = join(distDir, `breezy-vs-${version}.vsix`);
copyFileSync(builtVsix, outputVsix);
console.log(`Created ${outputVsix}`);
