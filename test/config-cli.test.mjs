// `fdeck project` and `fdeck config`: the CLI's writes to config.json go through the app's own write, and
// `fdeck reindex` suggests what the app suggests. Everything runs on scratch data dirs, roots and home folders.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { after, test } from 'node:test';
import { main } from '../src/cli/_main.mjs';
import { createDaemon } from '../src/daemon/daemon.mjs';
import { readConfigFile, writeConfig } from '../src/server/settings.mjs';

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

const repo = (dir, name) => {
  write(path.join(dir, name, '.git', 'config'), `[remote "origin"]\n\turl = https://github.com/acme/${name}.git\n`);
  write(path.join(dir, name, '.git', 'HEAD'), 'ref: refs/heads/main\n');
};

// A scratch home folder with a root of synthetic repos, a data dir whose config.json names it, and no index yet.
function scratch({ repos = [], config } = {}) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fdeck-config-')));
  temps.push(base);
  const root = path.join(base, 'projects');
  fs.mkdirSync(root);
  repos.forEach((name) => repo(root, name));
  const home = path.join(base, 'data');
  const file = path.join(home, 'config.json');
  write(file, config ?? { roots: [root] });
  const desktop = path.join(base, 'desktop');
  const env = { FLIGHTDECK_HOME: home, FLIGHTDECK_DESKTOP_SESSIONS: desktop, PATH: path.join(base, 'bin'), HOME: base };
  const fdeck = async (...argv) => {
    let out = '';
    let err = '';
    const code = await main(argv, {
      env, cwd: root, stdout: { write: (text) => (out += text) }, stderr: { write: (text) => (err += text) },
    });
    return { code, out, err, lines: out.split('\n').filter(Boolean) };
  };
  const json = async (...argv) => (await fdeck(...argv, '--json')).lines.map((line) => JSON.parse(line));
  const saved = () => JSON.parse(fs.readFileSync(file, 'utf8'));
  return { base, root, home, file, desktop, env, fdeck, json, saved };
}

test('config cli: a write keeps unknown keys, other projects and the file mode, and repeats to the same file', async () => {
  const ws = scratch({ config: { keepMe: { a: 1 }, notify: { sound: true, mine: 'x' }, projects: { acme: ['acme-*'] } } });
  fs.chmodSync(ws.file, 0o640);

  assert.equal((await ws.fdeck('project', 'set', 'globex', 'globex-*')).code, 0);
  assert.equal((await ws.fdeck('config', 'set', 'notify.afterMinutes', '9')).code, 0);

  assert.deepEqual(ws.saved(), {
    keepMe: { a: 1 },
    notify: { sound: true, mine: 'x', afterMinutes: 9 },
    projects: { acme: ['acme-*'], globex: ['globex-*'] },
  });
  assert.equal(fs.statSync(ws.file).mode & 0o777, 0o640);

  const once = fs.readFileSync(ws.file, 'utf8');
  await ws.fdeck('project', 'set', 'globex', 'globex-*');
  assert.equal(fs.readFileSync(ws.file, 'utf8'), once);

  // Removing the last project leaves an empty map, not a missing key.
  await ws.fdeck('project', 'rm', 'acme');
  await ws.fdeck('project', 'rm', 'globex');
  assert.deepEqual(ws.saved().projects, {});
  const empty = await ws.fdeck('project', 'list');
  assert.deepEqual([empty.code, empty.out], [3, '']);
});

test('config cli: a data dir that does not exist yet gets a private config.json', async () => {
  const ws = scratch();
  fs.rmSync(ws.home, { recursive: true });

  assert.equal((await ws.fdeck('project', 'set', 'acme', 'acme-*')).code, 0);

  assert.deepEqual(ws.saved(), { projects: { acme: ['acme-*'] } });
  assert.equal(fs.statSync(ws.file).mode & 0o777, 0o600);
});

test('config cli: a file changed between the read and the write is refused, not overwritten', () => {
  const ws = scratch({ config: { staleDays: 5 } });
  const { version } = readConfigFile(ws.home);
  fs.writeFileSync(ws.file, '{"staleDays":6}');

  assert.throws(
    () => writeConfig({ home: ws.home, homeFolder: ws.base, version, patch: { silentMinutes: 30 } }),
    { status: 409 },
  );
  assert.equal(fs.readFileSync(ws.file, 'utf8'), '{"staleDays":6}');
});

test('config cli: config set roots meets the disk rules of the app', async () => {
  const ws = scratch();
  const outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fdeck-outside-')));
  temps.push(outside);
  const before = fs.readFileSync(ws.file, 'utf8');

  for (const [value, message] of [[outside, 'a root must be inside the home folder'], [ws.base, 'a root cannot be the home folder itself']]) {
    const refused = await ws.fdeck('config', 'set', 'roots', JSON.stringify([ws.root, value]));
    assert.deepEqual([refused.code, refused.err], [2, `fdeck: ${message}\n`]);
  }
  assert.equal(fs.readFileSync(ws.file, 'utf8'), before);

  fs.mkdirSync(path.join(ws.base, 'more'));
  assert.equal((await ws.fdeck('config', 'set', 'roots', JSON.stringify([ws.root, '~/more']))).code, 0);
  assert.deepEqual(ws.saved().roots, [ws.root, '~/more']);
});

test('config cli: abandonedDays and reviewsIgnored refuse what is out of range', async () => {
  const ws = scratch();
  for (const [key, value] of [['abandonedDays', 0], ['abandonedDays', 366], ['abandonedDays', 1.5], ['abandonedDays', '7'],
    ['reviewsIgnored', 'globex-*'], ['reviewsIgnored', ['']], ['reviewsIgnored', ['**/**/**/**/**']]]) {
    assert.equal((await ws.fdeck('config', 'set', key, JSON.stringify(value))).code, 2, `${key} ${JSON.stringify(value)}`);
  }
  assert.equal((await ws.fdeck('config', 'set', 'abandonedDays', '1')).code, 0);
  assert.equal((await ws.fdeck('config', 'set', 'abandonedDays', '365')).code, 0);
  assert.equal(ws.saved().abandonedDays, 365);
});

test('config cli: a bad abandonedDays written by hand warns and reads as the default', async () => {
  const ws = scratch({ config: { abandonedDays: 'soon' } });

  const got = await ws.fdeck('config', 'get', 'abandonedDays');

  assert.deepEqual([got.code, got.out], [0, '14\n']);
  assert.equal(got.err, 'fdeck: abandonedDays must be a whole number of days from 1 to 365: using 14\n');
});

test('config cli: project list names the main checkouts each project matches, ten lines at most', async () => {
  const projects = Object.fromEntries(Array.from({ length: 11 }, (_, i) => [`p${i}`, ['nothing']]));
  const ws = scratch({ repos: ['acme-api', 'acme-web', 'globex-ios'] });
  write(ws.file, { roots: [ws.root], projects: { acme: ['acme-*'], ...projects } });
  assert.equal((await ws.fdeck('reindex')).code, 0);

  const [first] = await ws.json('project', 'list');
  assert.deepEqual(first, { type: 'project', name: 'acme', globs: ['acme-*'], repos: ['acme-api', 'acme-web'] });

  const listed = await ws.fdeck('project', 'list');
  assert.equal(listed.lines.length, 10);
  assert.equal(listed.lines[0], 'acme  acme-*  · 2 repos: acme-api, acme-web');
  assert.equal(listed.lines[9], '… 3 more: fdeck project list --all');
});

// What a request from the page's own origin reads.
const settingsOf = (server) => new Promise((resolve, reject) => {
  const options = { host: '127.0.0.1', port: server.port, path: '/api/settings', agent: false, headers: { host: `127.0.0.1:${server.port}` } };
  http.get(options, (res) => {
    let text = '';
    res.setEncoding('utf8');
    res.on('data', (chunk) => (text += chunk));
    res.on('end', () => resolve(JSON.parse(text)));
  }).on('error', reject);
});

async function serving(ws) {
  const daemon = createDaemon({ env: ws.env, notify: async () => {} });
  daemons.push(daemon);
  assert.equal((await daemon.open()).ok, true);
  const server = await daemon.serve({ homeFolder: ws.base, ...(mac ? {} : { isOwnPeer: async () => true }) });
  daemon.run();
  return server;
}

test('config cli: two project set calls make two projects the running app shows', async () => {
  const ws = scratch({ repos: ['globex-ios', 'globex-android'] });
  assert.equal((await ws.fdeck('reindex')).code, 0);
  const server = await serving(ws);
  const prefixes = (settings) => settings.projects.suggestions.filter((s) => s.source === 'prefix').map((s) => s.prefix);
  assert.deepEqual(prefixes(await settingsOf(server)), ['globex']);

  for (const [name, glob] of [['globex-mobile', 'globex-ios'], ['globex-tv', 'globex-android']]) {
    const set = await ws.fdeck('project', 'set', name, glob);
    // With a daemon there is nothing to say: it picks the file up itself.
    assert.deepEqual([set.code, set.err, set.out], [0, '', `${name}  ${glob}  · 1 repo: ${glob}\n`]);
  }

  const wanted = [['globex-mobile', ['globex-ios']], ['globex-tv', ['globex-android']]];
  const confirmed = (settings) => settings.projects.confirmed.map((p) => [p.name, p.repos]);
  const started = Date.now();
  let seen = await settingsOf(server);
  while (JSON.stringify(confirmed(seen)) !== JSON.stringify(wanted) && Date.now() - started < 5000) {
    await sleep(200);
    seen = await settingsOf(server);
  }
  assert.deepEqual(confirmed(seen), wanted);
  assert.deepEqual(prefixes(seen), []);
});

// A desktop session in `from` that added the folder `to`.
const addedFolder = (ws, from, to) => write(path.join(ws.desktop, 'account', 'org', 'local_one.json'), {
  cliSessionId: 'one',
  isArchived: false,
  originCwd: path.join(ws.root, from),
  sessionPermissionUpdates: [{ type: 'addDirectories', destination: 'session', directories: [path.join(ws.root, to)] }],
});

const suggested = async (ws) => (await ws.json('reindex'))[0].suggestions;

test('config cli: reindex drops a desktop pair once a configured project holds one of its repos', async () => {
  const ws = scratch({ repos: ['acme-web', 'initech-api'] });
  addedFolder(ws, 'acme-web', 'initech-api');
  assert.deepEqual(await suggested(ws), [{ source: 'desktop', repos: ['acme-web', 'initech-api'], added: 'initech-api' }]);

  await ws.fdeck('project', 'set', 'billing', 'initech-api');

  assert.deepEqual(await suggested(ws), []);
});

test('config cli: reindex suggests no prefix group that names a configured repo', async () => {
  const ws = scratch({ repos: ['globex-ios', 'globex-android', 'globex-web', 'globex-tv'] });
  await ws.fdeck('project', 'set', 'mobile', 'globex-ios', 'globex-android');

  assert.deepEqual(await suggested(ws), [{ source: 'prefix', prefix: 'globex', repos: ['globex-tv', 'globex-web'] }]);
});

test('config cli: reindex and the settings API suggest the same, and its line is the command that groups them', async () => {
  const ws = scratch({ repos: ['globex_ios', 'globex_android', 'acme-web', 'initech-api', "o'brien notes", 'umbrella'] });
  addedFolder(ws, "o'brien notes", 'umbrella');
  await ws.fdeck('project', 'set', 'billing', 'initech-api');
  const fromCli = await suggested(ws);
  const server = await serving(ws);

  assert.deepEqual((await settingsOf(server)).projects.suggestions, fromCli);

  const lines = (await ws.fdeck('reindex')).lines.filter((line) => line.startsWith('suggestion: '));
  assert.deepEqual(lines, [
    "suggestion: group globex_android, globex_ios with fdeck project set globex 'globex_*'",
    "suggestion: group o'brien notes, umbrella (a desktop session added one folder to the other)"
      + " with fdeck project set 'o'\\''brien notes' 'o'\\''brien notes' 'umbrella'",
  ]);
});

test('config cli: pilot keys are refused with exit 2, say where they change and write nothing', async () => {
  const ws = scratch();
  const before = fs.readFileSync(ws.file, 'utf8');

  for (const [key, value, where] of [
    ['pilot.enabled', 'true', 'switch a roadmap on in the Flightdeck app'],
    ['pilot.merge', '{"acme":"after-review"}', `edit ${ws.file} by hand`],
    ['pilot.maxSessions', '8', `edit ${ws.file} by hand`],
    ['pilot', '{"enabled":true}', `edit ${ws.file} by hand`],
  ]) {
    const refused = await ws.fdeck('config', 'set', key, value);
    assert.equal(refused.code, 2, key);
    assert.equal(refused.out, '');
    assert.ok(refused.err.startsWith(`fdeck: ${key} cannot be changed from the CLI: `), refused.err);
    assert.ok(refused.err.includes(where), refused.err);
  }
  assert.equal(fs.readFileSync(ws.file, 'utf8'), before);
  // A key that merely starts like it is an ordinary unknown key, not the pilot's.
  assert.equal((await ws.fdeck('config', 'set', 'pilots', '1')).code, 2);
});
