import { spawnSync } from 'node:child_process';

export function resolvePythonCommand(
  platform = process.platform,
  isAvailable = (command: string) => spawnSync(command, ['--version'], {
    windowsHide: true, stdio: 'ignore', timeout: 2_000,
  }).status === 0,
): string {
  const candidates = platform === 'win32' ? ['python', 'python3'] : ['python3', 'python'];
  return candidates.find(isAvailable) ?? candidates[0];
}

export function pythonBinaryName(service: 'sympy_server' | 'stt_server', platform = process.platform): string {
  return platform === 'win32' ? `${service}.exe` : service;
}
