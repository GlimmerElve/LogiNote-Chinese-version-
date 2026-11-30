const { rmSync, statSync } = require('node:fs');
const { join, resolve } = require('node:path');
const { spawnSync } = require('node:child_process');

const root = resolve(__dirname, '..');
const workDir = join('release', 'stt_build');
const distDir = join('release', 'stt_dist', 'stt_server');
const windows = process.platform === 'win32';
const output = resolve(root, distDir, windows ? 'stt_server.exe' : 'stt_server');
const python = windows ? 'python' : 'python3';

function run(command, args, timeout) {
  const result = spawnSync(command, args, {
    cwd: root, stdio: 'inherit', windowsHide: true, timeout,
    env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} failed (${result.signal || result.status})`);
}

try {
  rmSync(resolve(root, distDir), { recursive: true, force: true });
  console.log('[build-stt] Building one-file executable (no model weights)...');
  run(python, ['-m', 'PyInstaller', '--noconfirm', '--clean', '--onefile', '--console',
    '--name', 'stt_server', '--distpath', distDir, '--workpath', workDir, '--specpath', workDir,
    '--collect-binaries', 'sherpa_onnx', '--hidden-import', 'websockets.asyncio.server',
    join('python', 'stt_server.py')]);
  const binary = statSync(output, { throwIfNoEntry: false });
  if (!binary?.isFile() || (!windows && !(binary.mode & 0o111))) {
    throw new Error(`Missing executable: ${output}`);
  }
  run(output, ['--check-runtime'], 60_000);
  console.log(`[build-stt] Built and ran: ${output}`);
} catch (error) {
  rmSync(resolve(root, distDir), { recursive: true, force: true });
  console.error(`[build-stt] ${error.message}. Install python/requirements-stt-build.txt in the active Python environment.`);
  process.exitCode = 1;
}
