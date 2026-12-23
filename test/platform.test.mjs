// What each system does its own way, checked from any of them: every command is built or run through a runner here.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { openApp } from '../src/cli/app.mjs';
import { runLine, install as installLogon, uninstall as uninstallLogon } from '../src/daemon/logon.mjs';
import { serviceOf } from '../src/daemon/service.mjs';
import * as systemd from '../src/daemon/systemd.mjs';
import { watchTree } from '../src/daemon/watch.mjs';
import { folderSizes } from '../src/collect/git.mjs';
import { desktopDir } from '../src/index/desktop.mjs';
import { createNotifier, notifyCommand } from '../src/platform/notify.mjs';
import { openCommand } from '../src/platform/open.mjs';
import { createPeerCheck } from '../src/server/peer.mjs';
import { openShip } from '../src/server/ship.mjs';

const temps = [];
after(() => temps.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true })));
const temp = () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fdeck-platform-')));
  temps.push(dir);
  return dir;
};
const posixOnly = { skip: process.platform === 'win32' && 'POSIX paths' };

test('a link is one argument of the system\'s own opener, never a shell\'s', () => {
  const link = 'claude://code/new?q=a%20b&folder=%2Fx';
  assert.deepEqual(openCommand(link, { platform: 'darwin' }), ['/usr/bin/open', [link]]);
  assert.deepEqual(openCommand(link, { platform: 'linux' }), ['xdg-open', [link]]);
  assert.deepEqual(openCommand(link, { platform: 'win32', env: { SystemRoot: 'D:\\Win' } }),
    ['D:\\Win\\System32\\rundll32.exe', ['url.dll,FileProtocolHandler', link]]);
});

test('on Linux a new session nothing answered in the desktop app is opened in the terminal', async () => {
  const calls = [];
  const runner = (codes) => async (command, args) => {
    calls.push(args[0].split('?')[0]);
    return { code: codes.shift() };
  };
  assert.equal(await openShip('do it', '/w', runner([3, 0]), { platform: 'linux' }), 0);
  assert.equal(await openShip('do it', '/w', runner([0]), { platform: 'linux' }), 0);
  assert.equal(await openShip('do it', '/w', runner([1]), { platform: 'darwin' }), 1);
  assert.deepEqual(calls, ['claude://code/new', 'claude-cli://open', 'claude://code/new', 'claude://code/new']);
});

test('Linux: a connection is ours only when the kernel lists its client end, established, under our uid', async () => {
  const row = (local, remote, state, uid) =>
    `   0: 0100007F:${local} 0100007F:${remote} ${state} 00000000:00000000 00:00000000 00000000  ${uid}        0 4242 1`;
  const ends = { remotePort: 51000, localPort: 4000 }; // C738, 0FA0
  const asked = (table, uid = 1000) => createPeerCheck({ platform: 'linux', uid, read: async () => `head\n${table}\n` })(ends);
  assert.equal(await asked(row('C738', '0FA0', '01', 1000)), true);
  assert.equal(await asked(row('C738', '0FA0', '01', 1001)), false, 'another user');
  assert.equal(await asked(row('0FA0', 'C738', '01', 1000)), false, 'only the server\'s own end');
  assert.equal(await asked(row('C738', '0FA0', '06', 0), 0), false, 'a closed socket is root\'s whoever had it');
  assert.equal(await createPeerCheck({ platform: 'linux', uid: 1000, read: async () => { throw new Error('no'); } })(ends), false);
  assert.equal(await createPeerCheck({ platform: 'sunos' })(ends), false);
});

test('Windows: a connection is ours only when its client process is listed for our user', async () => {
  const ends = { remotePort: 51000, localPort: 4000 };
  const netstat = async () => '\r\nConexiones activas\r\n\r\n' +
    '  TCP    127.0.0.1:4000         127.0.0.1:51000        ESTABLISHED     10\r\n' +
    '  TCP    127.0.0.1:51000        127.0.0.1:4000         ESTABLISHED     77\r\n';
  const asks = [];
  const check = (tasklist) => createPeerCheck({
    platform: 'win32', user: 'ACME\\ana', netstat,
    tasklist: async (args) => {
      asks.push(args);
      return tasklist;
    },
  })(ends);
  assert.equal(await check('"chrome.exe","77","Console","1","120,000 K"\r\n'), true);
  assert.deepEqual(asks[0].slice(0, 4), ['/FI', 'PID eq 77', '/FI', 'USERNAME eq ACME\\ana']);
  assert.equal(await check('INFO: No tasks are running which match the specified criteria.\r\n'), false);
});

test('a notification carries its text as data on both systems', async () => {
  const note = { id: 'ab', title: 'Flightdeck', subtitle: 'acme-api', body: 'Asked: <b>"$(x)"</b>\n& more', sound: false };
  const linux = notifyCommand(note, { platform: 'linux', env: {} });
  assert.deepEqual([linux.command, ...linux.args], ['notify-send', '--app-name=Flightdeck', '--', 'Flightdeck',
    'acme-api · Asked: &lt;b&gt;"$(x)"&lt;/b&gt; &amp; more']);
  const windows = notifyCommand(note, { platform: 'win32', env: {}, url: 'http://127.0.0.1:4000/#/t/x' });
  assert.ok(windows.command.endsWith('powershell.exe'));
  assert.ok(!windows.args.join(' ').includes('$(x)'));
  assert.deepEqual([windows.env.FDECK_NOTE_BODY, windows.env.FDECK_NOTE_URL],
    ['acme-api · Asked: <b>"$(x)"</b> & more', 'http://127.0.0.1:4000/#/t/x']);

  const said = [];
  const tell = createNotifier({ log: (line) => said.push(line), platform: 'linux', env: {}, runner: async () => ({ code: null, missing: true }) });
  assert.deepEqual([await tell(note), await tell(note)], [false, false]);
  assert.deepEqual(said, ['notify: not shown (notify-send is not installed)'], 'once');
});

test('the systemd unit keeps odd paths whole, serves only its data dir, and is written only where systemd answers', posixOnly, async () => {
  const base = temp();
  const env = { FLIGHTDECK_HOME: path.join(base, 'my 100% home'), FLIGHTDECK_SYSTEMD_UNITS: path.join(base, 'units'), PATH: '/a:/b c' };
  const text = systemd.unitText({ env, node: '/opt/no de/$x/node', script: '/opt/deck.mjs' });
  assert.match(text, /^ExecStart="\/opt\/no de\/\$\$x\/node" "--expose-gc" .* "\/opt\/deck\.mjs" "daemon"$/m);
  assert.match(text, /^Environment="PATH=\/a:\/b c"$/m);
  assert.match(text, /^Environment="FLIGHTDECK_HOME=.*\/my 100%% home"$/m);

  await assert.rejects(systemd.install(env, { runner: async () => ({ code: null, stdout: '', stderr: '', missing: true }) }), /no systemd/);
  assert.ok(!fs.existsSync(systemd.unitPath(env)));

  const calls = [];
  const runner = async (args) => {
    calls.push(args[0]);
    return { code: 0, stdout: 'LoadState=loaded\nActiveState=active\nMainPID=42\n', stderr: '' };
  };
  const status = await systemd.install(env, { runner });
  assert.deepEqual([status.installed, status.running, status.pid], [true, true, 42]);
  assert.deepEqual(calls, ['show', 'daemon-reload', 'enable', 'restart', 'show']);
  assert.equal(await serviceOf('linux').owns(env, { runner }), true);
  assert.equal(await serviceOf('linux').owns({ ...env, FLIGHTDECK_HOME: base }, { runner }), false);
  assert.equal(await systemd.uninstall(env, { runner }), true);
  assert.ok(!fs.existsSync(systemd.unitPath(env)));
});

test('the Windows logon entry quotes its paths, names its data dir, and is removed only when it is there', async () => {
  const env = { FLIGHTDECK_HOME: temp(), SystemRoot: 'C:\\Windows' };
  const line = runLine({ env, node: 'C:\\Program Files\\nodejs\\node.exe', script: 'C:\\fd\\bin\\deck.mjs' });
  assert.ok(line.startsWith('"C:\\Windows\\System32\\conhost.exe" --headless "C:\\Program Files\\nodejs\\node.exe" --expose-gc'));
  assert.ok(line.endsWith(`"C:\\fd\\bin\\deck.mjs" daemon --home "${env.FLIGHTDECK_HOME}"`));

  let stored = null;
  const did = [];
  const runner = async ([action, , , , , , , data]) => {
    if (action === 'query') return stored ? { code: 0, stdout: `\r\nHKEY\r\n    Flightdeck    REG_SZ    ${stored}\r\n` } : { code: 1, stdout: '' };
    stored = action === 'add' ? data : null;
    return { code: 0, stdout: '' };
  };
  const steps = { stop: async () => did.push('stop'), launch: async () => did.push('launch') };
  assert.equal(await uninstallLogon(env, { runner, ...steps }), false);
  assert.equal((await installLogon(env, { runner, ...steps })).installed, true);
  assert.equal(await uninstallLogon(env, { runner, ...steps }), true);
  assert.deepEqual(did, ['stop', 'launch', 'stop']);
});

test('without Flightdeck.app the board opens in the browser, and says so when it cannot', async () => {
  const open = async (code, values = {}) => {
    let out = null;
    const calls = [];
    await openApp({ env: { FLIGHTDECK_HOME: temp() }, values: { json: true, ...values }, print() {}, json: (o) => (out = o) }, {
      platform: 'linux', ensure: async () => ({ port: 4000, started: true }),
      runner: async (...call) => (calls.push(call), { code }),
    });
    return { out, calls };
  };
  const { out, calls } = await open(0, { task: 'ab.T-01' });
  assert.deepEqual([out.window, calls], ['browser', [['xdg-open', ['http://127.0.0.1:4000/#/t/ab.T-01']]]]);
  assert.equal((await open(3)).out.window, null);
  assert.deepEqual((await open(0, { 'no-open': true })).calls, []);
});

test('the desktop app\'s records are looked for where each system keeps them', posixOnly, () => {
  assert.equal(desktopDir({ APPDATA: '/roaming' }, 'win32'), '/roaming/Claude/claude-code-sessions');
  assert.equal(desktopDir({ XDG_CONFIG_HOME: '/cfg' }, 'linux'), '/cfg/Claude/claude-code-sessions');
  assert.match(desktopDir({}, 'darwin'), /Library\/Application Support\/Claude\/claude-code-sessions$/);
});

test('sizes without du count files once and follow no link', async () => {
  const dir = temp();
  fs.mkdirSync(path.join(dir, 'a/b'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'a/one'), Buffer.alloc(3000));
  fs.writeFileSync(path.join(dir, 'a/b/two'), Buffer.alloc(500));
  if (process.platform !== 'win32') fs.symlinkSync(path.join(dir, 'a'), path.join(dir, 'loop'));
  assert.equal((await folderSizes([dir], {}, { platform: 'win32' })).get(dir), 3500);
});

test('Linux: a tree is watched by folder, new folders included, and excluded ones never', { skip: process.platform !== 'linux' }, async (t) => {
  const root = temp();
  fs.mkdirSync(path.join(root, 'app/docs'), { recursive: true });
  fs.mkdirSync(path.join(root, 'node_modules/x'), { recursive: true });
  const seen = new Set();
  const errors = [];
  const close = watchTree(root, { excluded: (name) => name.split('/').includes('node_modules') }, (name) => seen.add(name), (e) => errors.push(e.code));
  t.after(close);
  const until = async (name) => {
    for (let i = 0; i < 100 && !seen.has(name); i += 1) await sleep(10);
    assert.ok(seen.has(name), name);
  };
  fs.writeFileSync(path.join(root, 'app/docs/ROADMAP.md'), 'x');
  await until('app/docs/ROADMAP.md');
  fs.mkdirSync(path.join(root, 'app/new/deep'), { recursive: true });
  fs.writeFileSync(path.join(root, 'app/new/deep/a.md'), 'x');
  await until('app/new/deep/a.md');
  await sleep(50);
  fs.writeFileSync(path.join(root, 'app/new/deep/b.md'), 'x');
  await until('app/new/deep/b.md');
  fs.writeFileSync(path.join(root, 'node_modules/x/README.md'), 'x');
  await sleep(80);
  assert.ok(![...seen].some((name) => name.startsWith('node_modules')));
  assert.deepEqual(errors, []);

  const few = [];
  watchTree(root, { limit: 2 }, () => {}, (error) => few.push(error.code))();
  assert.deepEqual(few, ['TOO_MANY_FOLDERS'], 'said once');
});
