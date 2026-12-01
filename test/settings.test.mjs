// The Settings API (conventions.md, Settings API): the guarded write to config.json, what it refuses, and what the
// daemon does after it. Everything runs on a scratch data dir and a scratch home folder.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { after, test } from 'node:test';
import { main } from '../src/cli/_main.mjs';
import { put } from '../src/collect/cache.mjs';
import { createDaemon } from '../src/daemon/daemon.mjs';
import { openIndex } from '../src/index/db.mjs';
import { cpuMeter } from '../src/server/settings.mjs';

const mac = process.platform === 'darwin';
const temps = [];
const daemons = [];
after(async () => {
  await Promise.all(daemons.map((daemon) => daemon.stop()));
  temps.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true }));
});

const write = (file, content) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content));
};

const repo = (dir, name, roadmap = false) => {
  write(path.join(dir, name, '.git', 'config'), `[remote "origin"]\n\turl = https://github.com/acme/${name}.git\n`);
  write(path.join(dir, name, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  if (roadmap) {
    write(path.join(dir, name, 'docs', 'plan', 'ROADMAP.md'), `# ${name} plan: roadmap\n\n## Phases and tasks\n| Task | Repo | Status | PR |\n|---|---|---|---|\n` +
      `| [T-01](tasks/T-01.md) Work | ${name} | blocked | |\n`);
  }
};

// A scratch home folder holding the roots, with two `globex-*` repos (a prefix suggestion) and `acme-api`.
async function workspace(config = {}) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fdeck-settings-')));
  temps.push(base);
  const root = path.join(base, 'projects');
  repo(root, 'acme-api', true);
  repo(root, 'globex-ios');
  repo(root, 'globex-android');
  const home = path.join(base, 'data');
  write(path.join(home, 'config.json'), { roots: [root], keepMe: { any: 'thing' }, ...config });
  const env = { FLIGHTDECK_HOME: home, FLIGHTDECK_DESKTOP_SESSIONS: path.join(base, 'desktop'), PATH: path.join(base, 'bin'), HOME: base };
  assert.equal(await main(['reindex'], { env, cwd: root, stdout: { write() {} }, stderr: { write() {} } }), 0);
  const daemon = createDaemon({ env, notify: async () => {} });
  daemons.push(daemon);
  assert.equal((await daemon.open()).ok, true);
  const server = await daemon.serve({ homeFolder: base, ...(mac ? {} : { isOwnPeer: async () => true }) });
  const file = path.join(home, 'config.json');
  return { base, root, home, env, daemon, server, file };
}

function request(port, { method = 'GET', target = '/', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: target, agent: false, headers: { host: `127.0.0.1:${port}`, ...headers } }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => (text += chunk));
      res.on('end', () => resolve({ status: res.statusCode, text, json: () => JSON.parse(text) }));
    });
    req.on('error', reject);
    req.end(body === undefined ? undefined : JSON.stringify(body));
  });
}

const read = async (ws) => (await request(ws.server.port, { target: '/api/settings' })).json();

// A write as the page sends it: own Origin, the token, JSON.
async function patch(ws, change, { version, headers = {} } = {}) {
  const { port, token } = ws.server;
  return request(port, {
    method: 'POST', target: '/api/settings',
    headers: { origin: `http://127.0.0.1:${port}`, 'x-flightdeck-token': token, 'content-type': 'application/json', ...headers },
    body: { version: version ?? (await read(ws)).version, patch: change },
  });
}

test('a write without the token, from another origin or for another host is refused and writes nothing', async () => {
  const ws = await workspace();
  const before = fs.readFileSync(ws.file);
  const { port } = ws.server;
  const { version } = await read(ws);
  const body = { version, patch: { staleDays: 9 } };
  const json = { 'content-type': 'application/json' };
  const refused = [
    { origin: `http://127.0.0.1:${port}`, ...json },
    { origin: 'http://evil.example', 'x-flightdeck-token': ws.server.token, ...json },
    { host: `evil.example:${port}`, origin: `http://evil.example:${port}`, 'x-flightdeck-token': ws.server.token, ...json },
  ];
  for (const headers of refused) {
    assert.equal((await request(port, { method: 'POST', target: '/api/settings', headers, body })).status, 403);
  }
  assert.deepEqual(fs.readFileSync(ws.file), before);
});

test('a patch keeps unknown and untouched keys, and replaces the file by rename with its mode', async () => {
  const ws = await workspace({ staleDays: 4, notify: { afterMinutes: 7 } });
  fs.chmodSync(ws.file, 0o640);
  const inode = fs.statSync(ws.file).ino;
  const answer = await patch(ws, { 'notify.sound': true, 'appearance.animateCards': true });
  assert.equal(answer.status, 200);
  const saved = JSON.parse(fs.readFileSync(ws.file, 'utf8'));
  assert.deepEqual(saved.keepMe, { any: 'thing' });
  assert.equal(saved.staleDays, 4);
  assert.deepEqual(saved.notify, { afterMinutes: 7, sound: true });
  // Patched onto the file, not onto the defaults: no default key was written out.
  assert.deepEqual(saved.appearance, { animateCards: true });
  assert.equal(saved.buildDirs, undefined);
  assert.equal(fs.statSync(ws.file).mode & 0o777, 0o640);
  assert.notEqual(fs.statSync(ws.file).ino, inode);
  assert.deepEqual(fs.readdirSync(ws.home).filter((name) => name.endsWith('.tmp')), []);
  assert.equal(answer.json().config.appearance.animateHeaders, true);
});

test('a stale version, or a config.json broken on disk, is a 409 and nothing is written', async () => {
  const ws = await workspace();
  const { version } = await read(ws);
  fs.writeFileSync(ws.file, JSON.stringify({ roots: [ws.root], staleDays: 5 }));
  const changedMeanwhile = fs.readFileSync(ws.file);
  assert.equal((await patch(ws, { staleDays: 9 }, { version })).status, 409);
  assert.deepEqual(fs.readFileSync(ws.file), changedMeanwhile);

  fs.writeFileSync(ws.file, '{ "roots": [');
  const broken = await patch(ws, { staleDays: 9 });
  assert.equal(broken.status, 409);
  assert.match(broken.json().error, /invalid on disk/);
  assert.equal(fs.readFileSync(ws.file, 'utf8'), '{ "roots": [');
});

test('keys outside the allowlist, unsafe roots and build folders, and values out of range are 400s', async () => {
  const ws = await workspace();
  const file = path.join(ws.base, 'a-file');
  write(file, 'x');
  const outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fdeck-outside-')));
  temps.push(outside);
  fs.symlinkSync(outside, path.join(ws.base, 'link-out'));
  const before = fs.readFileSync(ws.file);
  const roots = (value) => ({ roots: [ws.root, value] });
  const refused = [
    [{ cache: { ghSeconds: 1 } }, 'cache'],
    [{ 'appearance.theme': 'dark', doneHiddenDays: 3 }, 'doneHiddenDays'],
    [roots(path.join(ws.base, 'missing')), 'roots'],
    [roots(file), 'roots'],
    [roots('/'), 'roots'],
    [roots(ws.base), 'roots'],
    [roots(path.join(ws.base, 'link-out')), 'roots'],
    [roots('relative/path'), 'roots'],
    [{ roots: [] }, 'roots'],
    ...['a/b', '..', 'tar*', '.git', ''].map((name) => [{ buildDirs: ['target', name] }, 'buildDirs']),
    [{ exclude: ['**/'.repeat(5) + 'x'] }, 'exclude'],
    [{ projects: { acme: ['**/'.repeat(5) + 'acme-*'] } }, 'projects'],
    [{ 'notify.states': ['asked', 'waiting'] }, 'notify.states'],
    [{ 'notify.afterMinutes': 121 }, 'notify.afterMinutes'],
    [{ staleDays: 0 }, 'staleDays'],
    [{ silentMinutes: 4 }, 'silentMinutes'],
    [{ silentMinutes: 20.5 }, 'silentMinutes'],
  ];
  for (const [change, field] of refused) {
    const answer = await patch(ws, change);
    assert.equal(answer.status, 400, JSON.stringify(change));
    assert.equal(answer.json().field, field, JSON.stringify(change));
    assert.ok(answer.json().message, 'the app gets words to show under the field');
  }
  assert.deepEqual(fs.readFileSync(ws.file), before);
  // The same rules let a good root in.
  fs.mkdirSync(path.join(ws.base, 'work'));
  assert.equal((await patch(ws, roots('~/work'))).status, 200);
});

test('Ignorar hides a prefix from the suggestions, here and in fdeck reindex', async () => {
  const ws = await workspace();
  const prefixes = (settings) => settings.projects.suggestions.filter((s) => s.source === 'prefix').map((s) => s.prefix);
  assert.deepEqual(prefixes(await read(ws)), ['globex']);
  const cli = async () => {
    const lines = [];
    await main(['reindex', '--json'], { env: ws.env, cwd: ws.root, stdout: { write: (t) => lines.push(t) }, stderr: { write() {} } });
    return JSON.parse(lines.join('')).suggestions.map((s) => s.prefix);
  };
  assert.deepEqual(await cli(), ['globex']);
  assert.equal((await patch(ws, { projectsIgnored: ['globex'] })).status, 200);
  assert.deepEqual(prefixes(await read(ws)), []);
  assert.deepEqual(await cli(), []);
});

test('a root added through the API is scanned and watched without a restart', async () => {
  const ws = await workspace();
  ws.daemon.run();
  const extra = path.join(ws.base, 'more');
  repo(extra, 'initech-api');
  assert.equal((await patch(ws, { roots: [ws.root, extra] })).status, 200);
  const settled = Date.now();
  // Watched: a roadmap written after the root went in shows on the board.
  await sleep(300);
  repo(extra, 'initech-web', true);
  const titles = async () => (await request(ws.server.port, { target: '/api/board' })).json().cards.map((c) => c.title);
  let found = false;
  while (!found && Date.now() - settled < 5000) {
    found = (await titles()).includes('initech-web plan');
    if (!found) await sleep(200);
  }
  assert.ok(found, 'the new roadmap reached the board within 5 s');
  const row = (await read(ws)).roots.find((r) => r.value === extra);
  assert.equal(row.repos, 2);
});

test('the notification event asks for a sound only with notify.sound on', async () => {
  for (const sound of [false, true]) {
    const ws = await workspace({ notify: { sound, states: ['blocked'], afterMinutes: 0 } });
    // A daemon of its own, which records what it would tell the app. The one serving stops first.
    await ws.daemon.stop();
    const sent = [];
    const daemon = createDaemon({ env: ws.env, notify: async (event) => sent.push(event) });
    daemons.push(daemon);
    await daemon.open();
    await daemon.tick();
    assert.deepEqual(sent.map((event) => [event.body, event.sound]), [['A task is blocked: Work', sound]]);
  }
});

test('with gh and localci missing, Integraciones says so and the rest of the settings answers', async () => {
  const ws = await workspace();
  const db = await openIndex(ws.home);
  put(db, 'gh:acme', { error: 'gh is not installed' });
  put(db, 'localci', { error: 'localci is not installed' });
  db.close();
  const answer = await request(ws.server.port, { target: '/api/settings' });
  assert.equal(answer.status, 200);
  const settings = answer.json();
  assert.equal(settings.integrations.gh.found, false);
  assert.equal(settings.integrations.localci.found, false);
  assert.equal(settings.integrations.claude.installed, false);
  assert.deepEqual(settings.config.roots, [ws.root]);
  assert.equal(settings.roots[0].repos, 3);
  assert.ok(settings.daemon.pid > 0 && settings.daemon.rss > 0);
});

test('Reiniciar goes through the same guard and runs the daemon\'s own restart after answering', async () => {
  const ws = await workspace();
  let restarted = 0;
  const server = await (async () => {
    // A second server for the same daemon would clash on server.json: stop the first, serve again with the hook.
    await ws.daemon.stop();
    const daemon = createDaemon({ env: ws.env, notify: async () => {} });
    daemons.push(daemon);
    await daemon.open();
    return daemon.serve({ homeFolder: ws.base, restart: () => (restarted += 1), ...(mac ? {} : { isOwnPeer: async () => true }) });
  })();
  const send = (headers) => request(server.port, { method: 'POST', target: '/api/daemon/restart', headers: { 'content-type': 'application/json', ...headers }, body: {} });
  assert.equal((await send({ origin: `http://127.0.0.1:${server.port}` })).status, 403);
  assert.equal((await send({ origin: `http://127.0.0.1:${server.port}`, 'x-flightdeck-token': server.token })).status, 200);
  await sleep(250);
  assert.equal(restarted, 1);
});

test('a hand edit of config.json is picked up: a new root is scanned without a restart', async () => {
  const ws = await workspace();
  ws.daemon.run();
  const extra = path.join(ws.base, 'by-hand');
  repo(extra, 'umbrella-api', true);
  fs.writeFileSync(ws.file, JSON.stringify({ ...JSON.parse(fs.readFileSync(ws.file, 'utf8')), roots: [ws.root, extra] }));
  const started = Date.now();
  let found = false;
  while (!found && Date.now() - started < 5000) {
    found = (await request(ws.server.port, { target: '/api/board' })).json().cards.some((c) => c.title === 'umbrella-api plan');
    if (!found) await sleep(200);
  }
  assert.ok(found, 'the hand-added root reached the board within 5 s');
});

test('the CPU figure is recent use, not the average since start', () => {
  // A daemon that spent 7.3 s of CPU on its first reindex and then went idle: `ps` reads 0 %.
  let at = 0;
  let micros = 0;
  const meter = cpuMeter({ clock: () => at, usage: () => ({ user: micros, system: 0 }) });
  assert.equal(meter.share(), null, 'no figure without an earlier sample');
  meter.sample();
  at = 10_000;
  micros = 7_300_000;
  meter.sample();
  assert.equal(meter.share(), 0.73, 'the busy start, over the sample a few seconds old');
  at = 15_000;
  meter.sample();
  at = 15_200;
  assert.equal(meter.share(), 0, 'idle since: 0 %, read against the older sample when the newer is too fresh');
  at = 18_000;
  micros += 60_000;
  assert.equal(meter.share(), 0.02, '60 ms of CPU over the last 3 s');
});
