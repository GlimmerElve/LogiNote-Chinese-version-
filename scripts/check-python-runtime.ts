import assert from 'node:assert/strict';
import { pythonBinaryName, resolvePythonCommand } from '../src/electron/pythonRuntime';

for (const [platform, preferred, fallback, suffix] of [
  ['win32', 'python', 'python3', '.exe'],
  ['linux', 'python3', 'python', ''],
  ['darwin', 'python3', 'python', ''],
] as const) {
  const probes: string[] = [];
  assert.equal(resolvePythonCommand(platform, name => { probes.push(name); return true; }), preferred);
  assert.deepEqual(probes.splice(0), [preferred]);
  assert.equal(resolvePythonCommand(platform, name => { probes.push(name); return name === fallback; }), fallback);
  assert.deepEqual(probes, [preferred, fallback]);
  assert.equal(resolvePythonCommand(platform, () => false), preferred);
  for (const service of ['sympy_server', 'stt_server'] as const) {
    assert.equal(pythonBinaryName(service, platform), `${service}${suffix}`);
  }
}
console.log('PASS Python command priority, fallback and packaged SymPy/STT names on Windows, Linux and macOS.');
