import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';

if (process.platform === 'linux') await checkPostinst();
else console.log('SKIP Debian postinst behavior check: requires Bash and Linux file modes.');

async function checkPostinst() {
  const { load } = createRequire(import.meta.url)('js-yaml');
  const { deb: { afterInstall, afterRemove } } = load(await fs.readFile(new URL('../electron-builder.yml', import.meta.url), 'utf8'));
  const script = await fs.readFile(new URL(`../${afterInstall}`, import.meta.url), 'utf8');
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'loginote-postinst-check-'));
  try {
    for (const [restriction, probeExit, expectedMode] of [[1, 0, 0o4755], [0, 1, 0o4755], [0, 0, 0o755], [null, 0, 0o755]]) {
      await fixture(scratch, script, { restriction, probeExit, expectedMode });
    }
    await fixture(scratch, script, { unsafe: 'symlink' });
    await fixture(scratch, script, { unsafe: 'owner' });
    for (const apparmor of ['load', 'parser-error', 'no-parser', 'no-kernel', 'missing', 'symlink', 'foreign']) {
      await fixture(scratch, script, { restriction: 1, expectedMode: 0o4755, apparmor });
    }
    await checkPostrm(scratch, await fs.readFile(new URL(`../${afterRemove}`, import.meta.url), 'utf8'));
    console.log('PASS Debian hooks: sandbox mode, scoped AppArmor load/degradation and removal, CLI link and cache refresh.');
  } finally {
    await fs.rm(scratch, { recursive: true, force: true });
  }
}

async function fixture(scratch, script, { restriction, probeExit, expectedMode, unsafe, apparmor }) {
  const root = await fs.mkdtemp(path.join(scratch, 'run-'));
  const program = path.join(root, 'postinst');
  const launcher = path.join(root, 'usr/bin/loginote');
  const app = path.join(root, 'opt/LogiNote');
  const sandbox = path.join(app, 'chrome-sandbox');
  const commands = path.join(root, 'commands');
  const sysctl = path.join(root, 'apparmor_restrict_unprivileged_userns');
  const bashEnv = path.join(root, 'shell-fixtures');
  const profile = path.join(root, 'etc/apparmor.d/loginote');
  const kernel = path.join(root, 'kernel-apparmor');
  if (apparmor && apparmor !== 'no-kernel') await fs.mkdir(kernel);
  await fs.mkdir(path.dirname(profile), { recursive: true });
  if (apparmor === 'symlink') {
    await fs.writeFile(`${profile}.existing`, 'synthetic profile');
    await fs.symlink(`${profile}.existing`, profile);
  } else if (apparmor && apparmor !== 'missing') {
    await fs.writeFile(profile, 'synthetic profile', { mode: 0o644 });
  }
  await fs.mkdir(path.dirname(launcher), { recursive: true });
  await fs.mkdir(app, { recursive: true });
  await fs.writeFile(path.join(app, 'loginote'), 'fixture');
  if (unsafe === 'symlink') await fs.symlink('loginote', sandbox);
  else await fs.writeFile(sandbox, 'fixture', { mode: 0o755 });
  if (restriction != null) await fs.writeFile(sysctl, `${restriction}\n`);
  await fs.writeFile(program, script.replaceAll('${sanitizedProductName}', 'LogiNote').replaceAll('${executable}', 'loginote')
    .replaceAll('/opt/', `${root}/opt/`).replaceAll('/usr/bin/', `${root}/usr/bin/`)
    .replace('/proc/sys/kernel/apparmor_restrict_unprivileged_userns', sysctl)
    .replace('/sys/kernel/security/apparmor', kernel).replace('/etc/apparmor.d/loginote', profile));
  await fs.writeFile(bashEnv, `
record() { printf '%s\n' "$*" >> "$COMMANDS"; }
stat() { if [ "$3" = "$PROFILE" ]; then printf '%s\n' "$PROFILE_OWNER"; else printf '%s\n' "$OWNER"; fi; }
command() { if [ "$*" = '-v apparmor_parser' ] && [ "$PARSER" = 'no-parser' ]; then return 1; fi; builtin command "$@"; }
apparmor_parser() { record apparmor_parser "$@"; [ "$PARSER" != 'parser-error' ]; }
runuser() { record runuser "$@"; return "$PROBE_EXIT"; }
update-alternatives() { record alternatives "$@"; return 1; }
update-mime-database() { record mime "$@"; }
update-desktop-database() { record desktop "$@"; }
gtk-update-icon-cache() { record icon "$@"; }
`);
  const result = spawnSync('bash', [program, 'configure'], {
    env: { ...process.env, BASH_ENV: bashEnv, COMMANDS: commands, OWNER: unsafe === 'owner' ? '1000:1000' : '0:0',
      PROBE_EXIT: String(probeExit ?? 0), PROFILE: profile, PROFILE_OWNER: apparmor === 'foreign' ? '1000:1000' : '0:0',
      PARSER: apparmor ?? 'no-parser' },
    encoding: 'utf8',
  });
  if (unsafe) {
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /expected a root-owned packaged sandbox/u);
    await assert.rejects(fs.lstat(launcher), { code: 'ENOENT' });
    return;
  }
  assert.equal(result.status, 0, result.stderr);
  assert.equal((await fs.stat(sandbox)).mode & 0o7777, expectedMode);
  assert.equal(await fs.readlink(launcher), path.join(app, 'loginote'));
  const configured = (await fs.readFile(commands, 'utf8')).trim().split('\n');
  assert.deepEqual(configured, [
    ...(restriction === 1 ? [] : ['runuser -u nobody -- unshare --user --map-root-user true']),
    ...(['load', 'parser-error'].includes(apparmor) ? [`apparmor_parser -r -K ${profile}`] : []),
    `alternatives --install ${launcher} loginote ${app}/loginote 100`,
    'mime /usr/share/mime', 'desktop /usr/share/applications', 'icon -q -t /usr/share/icons/hicolor',
  ]);
}

async function checkPostrm(scratch, script) {
  const program = path.join(scratch, 'postrm');
  const mock = path.join(scratch, 'remove-fixtures');
  const kernel = path.join(scratch, 'kernel-apparmor');
  await fs.mkdir(kernel);
  await fs.writeFile(program, script.replaceAll('${sanitizedProductName}', 'LogiNote').replaceAll('${executable}', 'loginote')
    .replace(/^app='\/opt\//mu, `app='${scratch}/opt/`).replace(/^launcher='\/usr\/bin\//mu, `launcher='${scratch}/usr/bin/`)
    .replace('/sys/kernel/security/apparmor', kernel));
  await fs.writeFile(mock, `
update-alternatives() { printf '%s\n' "$*"; }
apparmor_parser() { printf '%s\n' "$*"; IFS= read -r policy; printf '%s\n' "$policy"; return 1; }
`);
  for (const action of ['upgrade', 'remove', 'purge']) {
    const result = spawnSync('bash', [program, action], { env: { ...process.env, BASH_ENV: mock }, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, action === 'upgrade' ? '' : `--remove loginote ${scratch}/opt/LogiNote/loginote\n-R -K\nprofile loginote /opt/LogiNote/loginote {}\n`);
  }
}
