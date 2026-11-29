const { existsSync, rmSync, statSync } = require('fs');
const { join, resolve } = require('path');
const { spawnSync } = require('child_process');

const root = resolve(__dirname, '..');
const workDir = join('release', 'sympy_build');
const distDir = join('release', 'sympy_dist', 'sympy_server');
const script = join('python', 'sympy_server.py');
const binaryName = process.platform === 'win32' ? 'sympy_server.exe' : 'sympy_server';
const output = resolve(root, distDir, binaryName);

if (!existsSync(resolve(root, script))) {
  console.error('[build-sympy] python/sympy_server.py was not found.');
  process.exit(1);
}

rmSync(resolve(root, distDir), { recursive: true, force: true });

const args = [
  '--noconfirm',
  '--clean',
  '--onefile',
  '--name', 'sympy_server',
  '--distpath', distDir,
  '--workpath', workDir,
  '--specpath', workDir,
  '--hidden-import', 'sympy',
  '--hidden-import', 'antlr4',
  ...[
    'numpy', 'scipy', 'matplotlib', 'IPython', 'pytest', 'sphinx',
    'pandas', 'torch', 'torchaudio', 'onnxruntime', 'tensorflow',
    'dask', 'distributed', 'PyQt5', 'tkinter', 'notebook',
    'jupyterlab', 'bokeh',
  ].flatMap((name) => ['--exclude-module', name]),
  '--console',
  script,
];

console.log(`[build-sympy] Project root: ${root}`);
console.log('[build-sympy] Building one-file executable...');

const command = process.platform === 'win32' ? 'pyinstaller.exe' : 'pyinstaller';
const result = spawnSync(command, args, {
  cwd: root,
  encoding: 'utf8',
  windowsHide: true,
  detached: process.platform === 'win32',
  maxBuffer: 16 * 1024 * 1024,
  env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
});

if (result.stdout) process.stdout.write(result.stdout);
if (result.stderr) process.stderr.write(result.stderr);

if (result.error) {
  console.error(`[build-sympy] Failed to start PyInstaller: ${result.error.message}`);
  process.exit(1);
}
if (result.status !== 0) {
  console.error(`[build-sympy] PyInstaller failed with exit code ${result.status}.`);
  process.exit(result.status || 1);
}
const binary = statSync(output, { throwIfNoEntry: false });
if (!binary?.isFile() || (process.platform === 'linux' && (binary.mode & 0o777) !== 0o755)) {
  console.error(`[build-sympy] Build failed: ${binaryName} must be a regular executable (0755 on Linux).`);
  process.exit(1);
}

console.log(`[build-sympy] Built: ${output}`);
