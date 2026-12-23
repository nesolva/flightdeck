// Flightdeck.app from the daemon and the command line: launching it, what waits for it, installing it and opening it.
// No test here runs `open` or touches a real Applications folder: runners are injected and every bundle is a fake one in
// a temp folder.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { main } from '../src/cli/_main.mjs';
import { ensureServer, openApp } from '../src/cli/app.mjs';
import { applicationFolders, install } from '../src/cli/install.mjs';
import { launchApp } from '../src/daemon/app.mjs';
import { createDaemon } from '../src/daemon/daemon.mjs';
import { nodePath, scriptPath } from '../src/hooks/install.mjs';

// Bundle ids are read with plutil.
const skip = process.platform !== 'darwin';
const temps = [];
const daemons = [];
const streams = [];
after(async () => {
  streams.forEach((stream) => stream.close());
  await Promise.all(daemons.map((daemon) => daemon.stop()));
  temps.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true }));
});

function tempDir() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fdeck-app-')));
  temps.push(dir);
  return dir;
}

const write = (file, content) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content));
};

// A fake Flightdeck.app, or another app under its name.
function bundle(folder, { id = 'com.nesolva.flightdeck', version = 'one' } = {}) {
  const app = path.join(folder, 'Flightdeck.app');
  write(path.join(app, 'Contents', 'Info.plist'),
    `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict><key>CFBundleIdentifier</key><string>${id}</string></dict></plist>\n`);
  const binary = path.join(app, 'Contents', 'MacOS', 'Flightdeck');
  write(binary, `#!/bin/sh\n# ${version}\n`);
  fs.chmodSync(binary, 0o755);
  return app;
}

// One repo, `acme-api`, with one blocked task, indexed. Nothing is on the PATH.
async function workspace() {
  const base = tempDir();
  const repo = path.join(base, 'projects', 'acme-api');
  write(path.join(repo, '.git', 'config'), '[remote "origin"]\n\turl = https://github.com/acme/acme-api.git\n');
  write(path.join(repo, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  write(path.join(repo, 'docs', 'plan', 'ROADMAP.md'),
    '# Checkout: roadmap\n\n## Phases and tasks\n| Task | Repo | Status | PR |\n|---|---|---|---|\n| T-01 Work | acme-api | blocked | |\n');
  // With a space, as a real one may have: it has to reach the app as one argument.
  const home = path.join(base, 'acme data');
  write(path.join(home, 'config.json'), { roots: [path.join(base, 'projects')] });
  const env = { FLIGHTDECK_HOME: home, FLIGHTDECK_DESKTOP_SESSIONS: path.join(base, 'desktop'), PATH: tempDir() };
  assert.equal(await main(['reindex'], { env, cwd: repo, stdout: { write() {} }, stderr: { write() {} } }), 0);
  const log = () => {
    try {
      return fs.readFileSync(path.join(home, 'flightdeck.log'), 'utf8');
    } catch {
      return '';
    }
  };
  const asks = (title, since) => write(path.join(home, 'sessions', 'claude-acme-asks.json'), {
    tool: 'claude', sessionId: 'acme-asks', state: 'waiting', reason: 'asked', pending: false,
    since: new Date(since).toISOString(), lastEvent: new Date(since).toISOString(), cwd: base, title,
  });
  return { base, home, env, log, asks };
}

// An event stream marked as the app's. `take(n)` resolves with the first n `notify` and `show` events.
function appStream(port) {
  const events = [];
  let text = '';
  let wake = () => {};
  const req = http.get({
    host: '127.0.0.1', port, path: '/api/events', agent: false, headers: { 'x-flightdeck-client': 'app' },
  }, (res) => {
    res.setEncoding('utf8');
    res.on('data', (chunk) => {
      const blocks = (text + chunk).split('\n\n');
      text = blocks.pop();
      for (const block of blocks) {
        const found = /^event: (notify|show)\ndata: (.*)$/.exec(block);
        if (found) events.push({ name: found[1], data: JSON.parse(found[2]) });
      }
      wake();
    });
  });
  req.on('error', () => {});
  const stream = {
    close: () => req.destroy(),
    async take(count) {
      const deadline = Date.now() + 5000;
      while (events.length < count) {
        assert.ok(Date.now() < deadline, `${events.length} of ${count} events in 5 s`);
        await Promise.race([new Promise((resolve) => (wake = resolve)), sleep(100)]);
      }
      return events.slice(0, count);
    },
  };
  streams.push(stream);
  return stream;
}

// The server notices a stream opening or closing a moment later.
async function watching(server, expected) {
  for (let i = 0; server.watching() !== expected && i < 200; i += 1) await sleep(10);
  assert.equal(server.watching(), expected);
}
const gone = (server) => watching(server, false);

function post(server, target, body) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1', port: server.port, path: target, method: 'POST', agent: false,
      headers: { origin: `http://127.0.0.1:${server.port}`, 'x-flightdeck-token': server.token, 'content-type': 'application/json' },
    }, (res) => {
      res.resume();
      res.on('end', () => resolve(res.statusCode));
    });
    req.on('error', reject);
    req.end(JSON.stringify(body));
  });
}

const show = async (server, route) => assert.equal(await post(server, '/api/show', route), 200);

// A daemon serving on a clock the test sets. With `folders`, it looks for the app there and `open` goes to a recorder.
async function serving(ws, { folders, opens = async () => ({ code: 0 }) } = {}) {
  const clock = { at: Date.now() };
  const calls = [];
  const runner = (...call) => (calls.push(call), opens());
  const daemon = createDaemon({
    env: ws.env, now: () => clock.at,
    launchApp: folders ? (given) => launchApp({ ...given, folders, runner }) : null,
  });
  daemons.push(daemon);
  assert.equal((await daemon.open()).ok, true);
  const server = await daemon.serve({ isOwnPeer: async () => true });
  return { daemon, server, calls, pass: (ms) => (clock.at += ms), now: () => clock.at };
}

const background = (app, home) => ['/usr/bin/open', ['-g', '-a', app, '--args', '--background', '--home', home]];
const MINUTE = 60 * 1000;
const count = (text, pattern) => text.match(pattern)?.length ?? 0;

test('the daemon launches the app with its data dir at start and once for what waits, and hands it over when its stream connects', { skip }, async () => {
  const ws = await workspace();
  const [stranger, mine] = [tempDir(), tempDir()];
  // Another app of the same name comes first: only the bundle id picks ours.
  bundle(stranger, { id: 'com.acme.other' });
  const app = bundle(mine);
  const d = await serving(ws, { folders: [stranger, mine] });
  assert.deepEqual(d.calls, [background(app, ws.home)]);

  d.pass(2 * MINUTE);
  // Text from a session goes as event data: the arguments above never carry any of it.
  ws.asks('--args $(acme) "quoted"', d.now() - 10 * MINUTE);
  await d.daemon.tick();
  await show(d.server, { task: 'T-01' });
  assert.deepEqual(d.calls, [background(app, ws.home), background(app, ws.home)]);

  const first = appStream(d.server.port);
  const [note, route] = await first.take(2);
  assert.equal(note.name, 'notify');
  assert.equal(note.data.body, 'Asked you something: --args $(acme) "quoted"');
  assert.equal(note.data.target.open, 'claude:acme-asks');
  assert.deepEqual(route, { name: 'show', data: { task: 'T-01', roadmap: null } });
  await show(d.server, {});
  assert.deepEqual((await first.take(3))[2].data, { task: null, roadmap: null });
  assert.equal(d.calls.length, 2, 'a listening app is not launched');

  // Quit: the next event launches it again, however soon.
  first.close();
  await gone(d.server);
  await show(d.server, { roadmap: 'acme-plan' });
  assert.equal(d.calls.length, 3);
});

test('the daemon launches the app and holds twenty events for a minute, dropping the rest with a line in the log', { skip }, async () => {
  const ws = await workspace();
  const mine = tempDir();
  bundle(mine);
  const d = await serving(ws, { folders: [mine] });
  d.pass(2 * MINUTE);
  for (let i = 1; i <= 23; i += 1) await show(d.server, { task: `T-${i}` });
  assert.equal(d.calls.length, 2, 'once at start, once for all that wait');
  assert.equal(count(ws.log(), /more than 20 events wait/g), 1);

  const first = appStream(d.server.port);
  await first.take(20);
  await show(d.server, { task: 'now' });
  assert.deepEqual((await first.take(21)).map((event) => event.data.task),
    [...Array.from({ length: 20 }, (_, i) => `T-${i + 4}`), 'now']);

  first.close();
  await gone(d.server);
  await show(d.server, { task: 'stale' });
  d.pass(30_000);
  await show(d.server, { task: 'recent' });
  d.pass(30_000);
  const second = appStream(d.server.port);
  await second.take(1);
  await show(d.server, { task: 'after' });
  assert.deepEqual((await second.take(2)).map((event) => event.data.task), ['recent', 'after']);
  assert.equal(count(ws.log(), /app: dropped 1 event\(s\) it did not collect in time/g), 1);

  // With nothing connecting, the next tick says so.
  second.close();
  await gone(d.server);
  await show(d.server, { task: 'forgotten' });
  d.pass(MINUTE);
  await d.daemon.tick();
  assert.equal(count(ws.log(), /app: dropped 1 event\(s\) it did not collect in time/g), 2);
});

test('with no app installed the daemon never launches the app, holds nothing and says run fdeck install once', { skip }, async () => {
  const ws = await workspace();
  const [stranger, empty] = [tempDir(), tempDir()];
  bundle(stranger, { id: 'com.acme.other' });
  const d = await serving(ws, { folders: [stranger, empty] });
  ws.asks('Waiting', d.now() - 10 * MINUTE);
  await d.daemon.tick();
  await show(d.server, { task: 'T-01' });
  await show(d.server, {});
  assert.deepEqual(d.calls, []);
  assert.equal(count(ws.log(), /run fdeck install/g), 1);
  assert.doesNotMatch(ws.log(), /daemon: notified/);
  const stream = appStream(d.server.port);
  // Nothing was held: the first thing to arrive is what is sent now.
  await watching(d.server, true);
  await show(d.server, { task: 'now' });
  assert.equal((await stream.take(1))[0].data.task, 'now');

  // Installed since: found without a restart.
  const app = bundle(empty);
  stream.close();
  await gone(d.server);
  await show(d.server, {});
  assert.deepEqual(d.calls, [background(app, ws.home)]);
});

test('the daemon goes on when the app is missing a launch: a failing open is logged and what waited still arrives', { skip }, async () => {
  const ws = await workspace();
  const mine = tempDir();
  bundle(mine);
  let fails = async () => ({ code: 1 });
  const d = await serving(ws, { folders: [mine], opens: () => fails() });
  assert.match(ws.log(), /daemon: app: open failed \(1\)/);
  fails = async () => {
    throw Object.assign(new Error('boom'), { code: 'EACME' });
  };
  d.pass(2 * MINUTE);
  ws.asks('Waiting', d.now() - 10 * MINUTE);
  await d.daemon.tick();
  assert.match(ws.log(), /daemon: app: not launched \(EACME\)/);
  assert.match(ws.log(), /daemon: notified asked/);
  assert.doesNotMatch(ws.log(), /tick failed/);
  assert.equal((await appStream(d.server.port).take(1))[0].name, 'notify');
});

test('app.json holds node, script and the daemon\'s PATH, for its owner alone, and stays after it stops', { skip }, async () => {
  const only = { node: nodePath(), script: scriptPath() };
  const cases = [
    ['/opt/acme/bin:/usr/bin', { ...only, path: '/opt/acme/bin:/usr/bin' }],
    ['', only],
    [undefined, only],
  ];
  for (const [given, expected] of cases) {
    const ws = await workspace();
    if (given === undefined) delete ws.env.PATH;
    else ws.env.PATH = given;
    const d = await serving(ws);
    await d.daemon.stop();
    const file = path.join(ws.home, 'app.json');
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), expected);
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  }
});

test('the daemon still starts when the app is missing app.json because it cannot be written', { skip }, async () => {
  const ws = await workspace();
  fs.mkdirSync(path.join(ws.home, 'app.json'));
  const d = await serving(ws);
  await show(d.server, {});
  assert.ok(fs.existsSync(path.join(ws.home, 'server.json')));
  assert.match(ws.log(), /daemon: app\.json not written \(\w+\)/);
});

// `fdeck app` against a running daemon, with `open` recorded.
function command(env) {
  const calls = [];
  const state = { code: 0 };
  const run = async (values) => {
    let out = null;
    await openApp({ env, values: { json: true, ...values }, print: () => {}, json: (object) => (out = object) }, {
      runner: async (...call) => (calls.push(call), { code: state.code }),
      ensure: (given) => ensureServer(given, { start: () => assert.fail('it was running') }),
    });
    return out;
  };
  return { calls, state, run };
}

test('fdeck app opens the app on its data dir and then tells it which task or roadmap to show', { skip }, async () => {
  const ws = await workspace();
  const apps = tempDir();
  const installed = bundle(apps);
  const d = await serving(ws);
  const stream = appStream(d.server.port);
  const cli = command({ ...ws.env, FLIGHTDECK_APPLICATIONS: apps });

  assert.deepEqual(await cli.run({}), { type: 'app', url: d.server.url, started: false, window: 'app' });
  const opened = ['/usr/bin/open', ['-a', installed, '--args', '--home', ws.home]];
  assert.deepEqual(cli.calls, [opened]);
  assert.equal((await cli.run({ task: 'T-01' })).url, `${d.server.url}#/t/T-01`);
  await cli.run({ roadmap: 'acme-plan' });
  assert.deepEqual(cli.calls, [opened, opened, opened]);
  // The plain run before them told the app nothing.
  assert.deepEqual((await stream.take(2)).map((event) => event.data),
    [{ task: 'T-01', roadmap: null }, { task: null, roadmap: 'acme-plan' }]);

  assert.equal((await cli.run({ 'no-open': true, task: 'quiet' })).window, null);
  assert.equal(cli.calls.length, 3);
  cli.state.code = 1;
  await assert.rejects(cli.run({ task: 'unopened' }), /could not open Flightdeck\.app \(open exit 1\)/);
  await show(d.server, { task: 'last' });
  assert.equal((await stream.take(3))[2].data.task, 'last', 'neither of the two told the app anything');
});

test('fdeck app opens the app only when one is installed, and --no-open needs none', { skip }, async () => {
  const apps = tempDir();
  bundle(apps, { id: 'com.acme.other' });
  const env = { FLIGHTDECK_HOME: tempDir(), FLIGHTDECK_APPLICATIONS: apps };
  const never = { runner: () => assert.fail('nothing to open'), ensure: () => assert.fail('nothing to start') };
  const ctx = (values) => ({ env, values, print: () => {}, json: () => {} });
  await assert.rejects(openApp(ctx({}), never), /not installed: run fdeck install/);
  let out;
  await openApp({ ...ctx({ 'no-open': true, json: true }), json: (object) => (out = object) },
    { ...never, ensure: async () => ({ port: 4321, started: true }) });
  assert.deepEqual(out, { type: 'app', url: 'http://127.0.0.1:4321/', started: true, window: null });
});

// `fdeck install` with every file it can write in a temp folder, the hooks' included.
function installer({ source = bundle(tempDir()) } = {}) {
  const base = tempDir();
  const apps = path.join(base, 'Applications');
  const env = {
    FLIGHTDECK_HOME: path.join(base, 'home'), FLIGHTDECK_APPLICATIONS: apps,
    FLIGHTDECK_CLAUDE_SETTINGS: path.join(base, 'claude.json'), FLIGHTDECK_CURSOR_HOOKS: path.join(base, 'cursor.json'),
    CODEX_HOME: path.join(base, 'no-codex'),
  };
  const run = async (values = {}, deps = {}) => {
    const lines = [];
    const warnings = [];
    await install({
      env, values: { json: true, ...values }, print: () => {}, json: (line) => lines.push(line), warn: (line) => warnings.push(line),
    }, { source, running: async () => false, ...deps });
    return { lines: lines.filter((line) => line.tool === 'app'), warnings: warnings.join('\n') };
  };
  return { base, apps, env, source, run };
}

const versionIn = (app) => /# (\w+)/.exec(fs.readFileSync(path.join(app, 'Contents', 'MacOS', 'Flightdeck'), 'utf8'))[1];

test('fdeck install installs the app, changes nothing the second time, updates it and takes it out', { skip }, async () => {
  const t = installer();
  const file = path.join(t.apps, 'Flightdeck.app');
  const line = (over) => ({ type: 'install', tool: 'app', file, changed: true, backup: null, dryRun: false, remove: false, ...over });
  // The variable is the only folder: neither real one is looked at.
  assert.deepEqual(applicationFolders(t.env), [t.apps]);

  assert.deepEqual((await t.run({ 'dry-run': true })).lines, [line({ dryRun: true })]);
  assert.equal(fs.existsSync(t.apps), false);
  assert.deepEqual((await t.run()).lines, [line()]);
  assert.equal(versionIn(file), 'one');
  assert.ok(fs.statSync(path.join(file, 'Contents', 'MacOS', 'Flightdeck')).mode & 0o111);

  const inode = fs.statSync(file).ino;
  const again = await t.run({}, { running: async () => true });
  assert.deepEqual([again.lines, fs.statSync(file).ino], [[line({ changed: false })], inode]);
  assert.doesNotMatch(again.warnings, /quit/);

  bundle(path.dirname(t.source), { version: 'two' });
  await t.run({ 'dry-run': true });
  assert.equal(versionIn(file), 'one');
  const updated = await t.run({}, { running: async (app) => app === file });
  assert.match(updated.warnings, /quit it and open it again/);
  assert.equal(versionIn(file), 'two');
  assert.deepEqual(fs.readdirSync(t.apps), ['Flightdeck.app'], 'no temporary copy is left');

  assert.deepEqual((await t.run({ remove: true, 'dry-run': true })).lines, [line({ dryRun: true, remove: true })]);
  assert.ok(fs.existsSync(file));
  assert.deepEqual((await t.run({ remove: true })).lines, [line({ remove: true })]);
  assert.deepEqual(fs.readdirSync(t.apps), []);
  assert.deepEqual((await t.run({ remove: true })).lines, [line({ file: null, changed: false, remove: true })]);
});

test('fdeck install installs the app only over its own bundle: another one is neither replaced nor removed', { skip }, async () => {
  const unreadable = (folder) => write(path.join(folder, 'Flightdeck.app', 'Contents', 'MacOS', 'Flightdeck'), '# theirs\n');
  const other = (folder) => bundle(folder, { id: 'com.acme.other', version: 'theirs' });
  for (const theirs of [other, unreadable]) {
    const t = installer();
    theirs(t.apps);
    const file = path.join(t.apps, 'Flightdeck.app');
    await assert.rejects(t.run(), /is not Flightdeck's app and was left alone/);
    assert.equal(versionIn(file), 'theirs');
    // The hooks do not wait for the app.
    assert.match(fs.readFileSync(t.env.FLIGHTDECK_CLAUDE_SETTINGS, 'utf8'), /hook claude Stop/);
    const removed = await t.run({ remove: true });
    assert.equal(removed.lines[0].changed, false);
    assert.match(removed.warnings, /left alone/);
    assert.equal(versionIn(file), 'theirs');
  }
});

test('fdeck install installs the app in the next folder when the first cannot be written', { skip: skip || process.getuid?.() === 0 }, async (t) => {
  const ws = installer();
  const locked = tempDir();
  fs.chmodSync(locked, 0o555);
  t.after(() => fs.chmodSync(locked, 0o755));
  const user = path.join(tempDir(), 'Applications');
  const folders = [locked, user];
  assert.equal((await ws.run({ 'dry-run': true }, { folders })).lines[0].file, path.join(user, 'Flightdeck.app'));
  assert.equal(fs.existsSync(user), false);
  assert.equal((await ws.run({}, { folders })).lines[0].file, path.join(user, 'Flightdeck.app'));
  assert.equal(versionIn(path.join(user, 'Flightdeck.app')), 'one');
  assert.equal((await ws.run({}, { folders })).lines[0].changed, false);
});

test('fdeck install installs the app in the next folder when macOS refuses the replacement, and names the old copy', { skip }, async (t) => {
  const ws = installer();
  const [first, user] = [tempDir(), tempDir()];
  const old = bundle(first, { version: 'old' });
  // A folder that reads as writable and still refuses the rename, as macOS may for an app in /Applications.
  execFileSync('/usr/bin/chflags', ['uchg', old]);
  t.after(() => execFileSync('/usr/bin/chflags', ['nouchg', old]));
  const done = await ws.run({}, { folders: [first, user] });
  assert.equal(done.lines[0].file, path.join(user, 'Flightdeck.app'));
  assert.ok(done.warnings.includes(`an older copy stays at ${old} and is the one that opens`));
  assert.equal(versionIn(old), 'old', 'the copy that could not be replaced is whole');
  assert.deepEqual(fs.readdirSync(first), ['Flightdeck.app']);
});

test('fdeck install installs the app nowhere when this install ships none, and says so', { skip }, async () => {
  const t = installer({ source: path.join(tempDir(), 'Flightdeck.app') });
  const done = await t.run();
  assert.deepEqual([done.lines[0].file, done.lines[0].changed], [null, false]);
  assert.match(done.warnings, /this install has no Flightdeck\.app/);
  assert.equal(fs.existsSync(t.apps), false);
});
