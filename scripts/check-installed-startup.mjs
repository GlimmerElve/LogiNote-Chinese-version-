import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { assertInstallerOutputIntegrity } from './installer-output-integrity.mjs';

// Explicitly opt in to testing an already installed executable. Never run an
// installer, alter an existing profile, read the user's anchor, or call a model.
const [executableInput, parentInput, ...options] = process.argv.slice(2);
assert.ok(executableInput && parentInput && options.every(option => option === '--require-stt'),
  'Usage: node scripts/check-installed-startup.mjs <installed-executable> <evidence-parent> [--require-stt]');
const executable = await fs.realpath(executableInput);
const isLinux = process.platform === 'linux';
assert.equal(path.basename(executable).toLowerCase(), isLinux ? 'loginote' : 'loginote.exe');
const resources = path.join(path.dirname(executable), 'resources');
const sttBinary = path.join(resources, 'stt_server', isLinux ? 'stt_server' : 'stt_server.exe');
const hasStt = await fs.stat(sttBinary)
  .then(info => info.isFile(), error => { if (error.code === 'ENOENT') return false; throw error; });
if (options.includes('--require-stt')) assert.ok(hasStt, `Missing installed STT at ${sttBinary}`);
await assertInstallerOutputIntegrity([executable]);
const parent = await fs.realpath(parentInput);
const root = await fs.mkdtemp(path.join(parent, 'installed-startup-'));
const profile = path.join(root, 'synthetic-home');
const dataRoot = path.join(root, 'synthetic-data');
let temporary = path.join(root, 'temporary');
const roaming = path.join(profile, 'AppData/Roaming');
const local = path.join(profile, 'AppData/Local');
const configHome = path.join(profile, '.config'), dataHome = path.join(profile, '.local/share');
for (const directory of [path.join(profile, '.logi-note'), dataRoot, roaming, local, configHome, dataHome, ...(isLinux ? [] : [temporary])]) await fs.mkdir(directory, { recursive: true });
await fs.writeFile(path.join(profile, '.logi-note/storage-config.json'), JSON.stringify({ dataRoot }));
let chromium;
try { ({ chromium } = createRequire(import.meta.url)('playwright')); }
catch {
  const moduleDirectory = process.env.LOGINOTE_PLAYWRIGHT_MODULES
    || path.join(os.homedir(), '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules');
  try { ({ chromium } = createRequire(path.join(moduleDirectory, 'package.json'))('playwright')); }
  catch { throw new Error('Installed startup acceptance requires a development Playwright runtime; set LOGINOTE_PLAYWRIGHT_MODULES to its node_modules directory. Packaging itself does not require it.'); }
}
const proof = { executable, root, dataRoot, launches: [], ok: false };
const env = Object.fromEntries(['SystemRoot', 'WINDIR', 'PATH', 'PATHEXT', 'COMSPEC', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE',
  'DISPLAY', 'WAYLAND_DISPLAY', 'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS', 'XAUTHORITY']
  .filter(name => process.env[name]).map(name => [name, process.env[name]]));
Object.assign(env, { USERPROFILE: profile, APPDATA: roaming, LOCALAPPDATA: local,
  HOME: profile, XDG_CONFIG_HOME: configHome, XDG_DATA_HOME: dataHome,
  ELECTRON_ENABLE_LOGGING: '1', HF_HUB_OFFLINE: '1', TRANSFORMERS_OFFLINE: '1', HF_DATASETS_OFFLINE: '1' });
const bounded = async (promise, message, ms = 30_000) => {
  let timer;
  try { return await Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(message)), ms); })]); }
  finally { clearTimeout(timer); }
};
// Verify this environment's home resolution before entering the packaged app.
const home = await new Promise((resolve, reject) => {
  const child = spawn(process.execPath, ['-e', 'process.stdout.write(require("node:os").homedir())'], { env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = ''; child.stdout.on('data', value => { output += value; });
  child.once('error', reject); child.once('close', code => code === 0 ? resolve(output) : reject(new Error('Synthetic home preflight failed')));
});
assert.equal(path.resolve(home), profile);
const fixtureNote = {
  id: 'installed-startup-smoke', title: 'Installed startup fixture', content: 'Synthetic note persisted across restart.',
  noteType: 'knowledge', tags: [], links: [], backlinks: [], dueDates: [],
  createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
};

async function procIdentity(pid) {
  const stat = await fs.readFile(`/proc/${pid}/stat`, 'utf8').catch(error => {
    if (error.code !== 'ENOENT' && error.code !== 'ESRCH') throw error;
  });
  return stat?.slice(stat.lastIndexOf(')') + 2).split(' ')[19];
}

async function ownedBackendProcesses(parent, executablePath) {
  const children = await fs.readFile(`/proc/${parent}/task/${parent}/children`, 'utf8').catch(error => {
    if (error.code !== 'ENOENT' && error.code !== 'ESRCH') throw error;
    return '';
  });
  const processes = [];
  for (const entry of children.trim().split(/\s+/u).filter(Boolean)) {
    const pid = Number(entry);
    const start = await procIdentity(pid);
    const binary = await fs.readlink(`/proc/${pid}/exe`).catch(() => '');
    if (start && binary === executablePath) processes.push({ pid, start, binary });
    processes.push(...await ownedBackendProcesses(pid, executablePath));
  }
  return processes;
}

try {
  // Chromium's ProcessSingleton socket must fit in sockaddr_un.sun_path even with a long evidence path.
  if (isLinux) temporary = await fs.mkdtemp('/tmp/loginote-startup-');
  proof.temporary = temporary;
  Object.assign(env, { TEMP: temporary, TMP: temporary, TMPDIR: temporary });
  for (let attempt = 1; attempt <= 2; attempt++) {
    let log = '', browser, child;
    const pageErrors = [];
    const run = { attempt, loaded: false, pageErrors };
    proof.launches.push(run);
    try {
      child = spawn(executable, [`--user-data-dir=${dataRoot}`, '--remote-debugging-port=0', '--enable-logging=stderr'],
        { cwd: path.dirname(executable), env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
      run.pid = child.pid;
      const exited = new Promise(resolve => {
        child.once('error', error => resolve({ error }));
        child.once('close', (code, signal) => resolve({ code, signal }));
      });
      child.stdout.on('data', value => { log += value; }); child.stderr.on('data', value => { log += value; });
      let endpoint;
      for (let i = 0; i < 300; i++) {
        endpoint = log.match(/DevTools listening on (ws:\/\/[^\s]+)/u)?.[1];
        if (endpoint || child.exitCode !== null || child.signalCode !== null) break;
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      const logPath = path.join(root, `launch-${attempt}.log`);
      assert.ok(endpoint, `Installed executable did not expose a renderer (exit=${child.exitCode}, signal=${child.signalCode}). See ${logPath}`);
      browser = await chromium.connectOverCDP(endpoint);
      const context = browser.contexts()[0];
      await context.route(/^https?:\/\//u, route => {
        const hostname = new URL(route.request().url()).hostname;
        return ['127.0.0.1', 'localhost', '[::1]'].includes(hostname) ? route.continue() : route.abort();
      });
      const page = context.pages().find(candidate => candidate.url().includes('index.html')) || context.pages()[0] || await context.waitForEvent('page');
      page.on('pageerror', error => pageErrors.push(error.message));
      await page.waitForFunction(() => !!window.electronAPI?.storage?.getRoot && document.body.innerText.includes('学习'), undefined, { timeout: 45_000 });
      const storage = await page.evaluate(() => window.electronAPI.storage.getRoot());
      assert.equal(path.resolve(storage.root), dataRoot, 'Installed app must use only the synthetic data root');
      assert.equal(storage.custom, true);
      assert.ok(page.url().includes('app.asar') && page.url().includes('dist/index.html'), 'Must load the actual installed app.asar renderer');
      if (hasStt) {
        const deadline = performance.now() + 45_000;
        const failure = 'Installed STT did not reply with final to a stop request within 45 seconds';
        run.sttResponded = false;
        while (performance.now() < deadline) {
          run.sttResponded = await bounded(page.evaluate(async () => {
            const port = await window.electronAPI.stt.getPort();
            if (!port) return false;
            return new Promise(resolve => {
              const socket = new WebSocket(`ws://127.0.0.1:${port}`);
              const finish = ok => { clearTimeout(timer); socket.close(); resolve(ok); };
              const timer = setTimeout(() => finish(false), 1000);
              socket.onopen = () => socket.send('{"type":"stop"}');
              socket.onmessage = event => finish(JSON.parse(event.data).type === 'final');
              socket.onerror = () => finish(false);
            });
          }), failure, deadline - performance.now());
          if (run.sttResponded) break;
          await new Promise(resolve => setTimeout(resolve, 250));
        }
        assert.equal(run.sttResponded, true, failure);
        if (isLinux) {
          run.stt = await ownedBackendProcesses(child.pid, sttBinary);
          assert.ok(run.stt.length >= 2, 'Must observe both STT PyInstaller processes before shutdown');
        }
      }
      if (isLinux) {
        const updater = await page.evaluate(async () => {
          const { check, download, quitAndInstall } = window.electronAPI.updater;
          return [await check(), await download(), await quitAndInstall()];
        });
        assert.equal(updater.length, 3);
        for (const result of updater) {
          assert.equal(result.ok, false);
          assert.match(result.message, /GitHub Releases.*\.deb/u);
        }
        if (!hasStt) {
          assert.match(log, /Packaged backend not found; skipping STT startup/u);
          run.sttSkipped = true;
        }
        run.updater = updater;

        const note = await page.evaluate(async ({ attempt, fixtureNote }) => {
          const { loadVault, saveVault } = window.electronAPI.vault;
          const notes = await loadVault();
          if (attempt === 1) await saveVault([...notes, fixtureNote]);
          return (await loadVault()).find(note => note.id === fixtureNote.id);
        }, { attempt, fixtureNote });
        assert.equal(note?.content, fixtureNote.content, 'Synthetic note must survive the restart');
        run.notePersisted = true;

        const computation = await page.evaluate(() => window.electronAPI.compute.run({ cmd: 'simplify', args: { expr: 'x+x' } }));
        assert.equal(computation.ok, true, JSON.stringify(computation));
        assert.equal(computation.result.result, '2*x');
        run.sympyResult = computation.result.result;
        run.sympy = await ownedBackendProcesses(child.pid, path.join(resources, 'sympy_server/sympy_server'));
        assert.ok(run.sympy.length >= 2, 'Must observe both PyInstaller bootloader and worker before shutdown');
      }
      assert.deepEqual(pageErrors, [], 'Installed renderer must not throw uncaught errors');
      run.loaded = true; run.url = page.url(); run.dataRoot = storage.root;
      await page.evaluate(() => window.electronAPI.windowControls.close());
      const result = await bounded(exited, 'Installed app did not exit cleanly within 30 seconds');
      if (result.error) throw result.error;
      assert.equal(result.code, 0);
      for (const { pid, start, binary } of [...(run.sympy ?? []), ...(run.stt ?? [])]) {
        assert.notEqual(await procIdentity(pid), start, `Owned process ${pid} (${binary}) survived application exit`);
      }
      if (run.sympy) run.sympyStopped = true;
      if (run.stt) run.sttStopped = true;
      console.log(JSON.stringify({ attempt, loaded: true, isolatedData: true, exitCode: result.code,
        sttResponded: run.sttResponded, sttStopped: run.sttStopped,
        ...(isLinux ? { manualUpdates: true, notePersisted: true, sympyStopped: true } : {}) }));
    } finally {
      if (child) {
        run.exitCode = child.exitCode;
        run.exitSignal = child.signalCode;
      }
      await fs.writeFile(path.join(root, `launch-${attempt}.log`), log);
      await browser?.close().catch(() => {});
      // Only this owned acceptance process, never an application found by name.
      if (child && child.exitCode === null) child.kill();
    }
  }
  proof.ok = true;
  console.log(`PASS actual installed executable: two isolated launches, real preload/renderer/storage IPC, clean exit and restart. Evidence: ${root}`);
} finally {
  try { await fs.writeFile(path.join(root, 'result.json'), JSON.stringify(proof, null, 2)); }
  finally { if (isLinux && proof.temporary) await fs.rm(temporary, { recursive: true, force: true }); }
}
