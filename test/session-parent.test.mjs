import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, test } from 'node:test';
import { main } from '../src/cli/_main.mjs';

const temps = [];
after(() => temps.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true })));

function write(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(content, null, 2)}\n`);
}

// A temp home, records folder and work folder, with synthetic hook files and desktop records.
function setup() {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fdeck-parent-')));
  temps.push(base);
  const home = path.join(base, 'home');
  const desktop = path.join(base, 'desktop');
  const work = path.join(base, 'acme-api');
  fs.mkdirSync(work);
  const env = { FLIGHTDECK_HOME: home, FLIGHTDECK_DESKTOP_SESSIONS: desktop, PATH: path.join(base, 'bin') };

  const run = async (...argv) => {
    let out = '';
    let err = '';
    const code = await main(argv, {
      env,
      cwd: base,
      stdout: { write: (text) => (out += text) },
      stderr: { write: (text) => (err += text) },
    });
    return { code, out, err };
  };
  const session = (id, over = {}) => {
    const tool = over.tool ?? 'claude';
    const at = new Date(Date.now() - 60_000).toISOString();
    write(path.join(home, 'sessions', `${tool}-${id}.json`), {
      tool, sessionId: id, state: 'working', reason: null, pending: false, askedFlag: false, since: at, lastEvent: at,
      cwd: work, title: null, transcriptPath: null, ...over,
    });
  };
  const recordFile = (name) => path.join(desktop, 'account', 'org', `${name}.json`);
  const record = (name, content) => write(recordFile(name), { isArchived: false, ...content });
  const list = async (...argv) => {
    const { out, err } = await run('sessions', '--json', ...argv);
    assert.ok(out, err);
    return Object.fromEntries(out.trim().split('\n').map((line) => JSON.parse(line)).map((s) => [s.sessionId, s]));
  };
  const index = async () => assert.equal((await run('reindex', '--root', work)).code, 0);
  return { home, desktop, env, session, record, recordFile, list, index };
}

const spawnedFrom = (name) => ({ sessionId: name, taskId: 'task-1', name: 'acme-worker' });

function dispatched(t, parent = {}) {
  t.record('local_parent-1', { cliSessionId: 'cli-parent', title: 'Ship dispatch acme-api', ...parent });
  t.record('local_child-1', { cliSessionId: 'cli-child', title: 'T-01 Work', spawnedFrom: spawnedFrom('local_parent-1') });
  t.session('cli-parent');
  t.session('cli-child');
}

const PARENT = { id: 'cli-parent', title: 'Ship dispatch acme-api' };

test('session parent: resolved', async () => {
  const t = setup();
  await t.index();
  dispatched(t);
  t.session('cli-alone');
  t.session('cursor-1', { tool: 'cursor' });

  const sessions = await t.list();
  assert.deepEqual(sessions['cli-child'].parent, PARENT);
  assert.equal(sessions['cli-parent'].parent, null);
  assert.equal(sessions['cli-alone'].parent, null);
  assert.equal(sessions['cursor-1'].parent, null);
});

test('session parent: archived parent', async () => {
  const t = setup();
  await t.index();
  dispatched(t, { isArchived: true });

  const sessions = await t.list('--all');
  assert.deepEqual(Object.keys(sessions), ['cli-child']);
  assert.deepEqual(sessions['cli-child'].parent, PARENT);
});

test('session parent: unknown and malformed', async () => {
  const t = setup();
  await t.index();
  t.record('local_bare-1', {});
  const cases = {
    missing: [spawnedFrom('local_gone'), { id: null, title: null }],
    untitled: [spawnedFrom('local_bare-1'), { id: null, title: null }],
    string: ['local_bare-1', null],
    number: [7, null],
    nothing: [null, null],
    keyless: [{ taskId: 'task-1' }, null],
    numeric: [{ sessionId: 7 }, null],
    other: [{ sessionId: 'not a record name' }, null],
  };
  for (const [id, [value]] of Object.entries(cases)) {
    t.record(`local_${id}`, { cliSessionId: id, spawnedFrom: value });
    t.session(id);
  }

  const sessions = await t.list();
  assert.deepEqual(
    Object.fromEntries(Object.entries(sessions).map(([id, s]) => [id, s.parent])),
    Object.fromEntries(Object.entries(cases).map(([id, [, parent]]) => [id, parent])),
  );
});

test('session parent: migration 008', async () => {
  const t = setup();
  dispatched(t);
  t.record('local_old-1', { cliSessionId: 'cli-old', isArchived: true });
  t.session('cli-old', { state: 'ended' });
  // Last written before any live session began: the sync of a read does not parse it again.
  const lastWeek = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
  fs.utimesSync(t.recordFile('local_old-1'), lastWeek, lastWeek);

  // The index as 0.3.1 left it, each row up to date with its file.
  fs.mkdirSync(t.home, { recursive: true });
  const old = new DatabaseSync(path.join(t.home, 'index.sqlite'));
  for (const name of ['001-roadmaps', '002-sessions', '003-cache', '004-snoozes', '005-closed-sessions', '006-last-good']) {
    old.exec((await import(`../src/index/migrations/${name}.mjs`)).default);
  }
  old.exec('PRAGMA user_version = 6');
  const insert = old.prepare(
    "INSERT INTO desktop_records (path, mtime, cli_id, title, needs_user, archived, cwd, added) VALUES (?, ?, ?, ?, 0, ?, NULL, '[]')",
  );
  for (const [name, cliId, title, archived] of [
    ['local_parent-1', 'cli-parent', 'Ship dispatch acme-api', 0],
    ['local_child-1', 'cli-child', 'T-01 Work', 0],
    ['local_old-1', 'cli-old', null, 1],
  ]) {
    insert.run(t.recordFile(name), fs.statSync(t.recordFile(name)).mtimeMs, cliId, title, archived);
  }
  old.close();

  const sessions = await t.list('--all');
  assert.deepEqual(sessions['cli-child'].parent, PARENT);
  // The row the read left unparsed is still known to be archived.
  assert.equal(sessions['cli-old'], undefined);
});

test('session parent: no records folder', async () => {
  const t = setup();
  await t.index();
  t.session('cli-child', { title: 'from the hook' });

  const without = await t.list();
  assert.equal(without['cli-child'].parent, null);
  assert.equal(without['cli-child'].title, 'from the hook');

  dispatched(t);
  assert.deepEqual((await t.list())['cli-child'].parent, PARENT);
  // A file where the folder was cannot be listed: the index keeps what it read, but nobody's parent is known.
  fs.rmSync(t.desktop, { recursive: true });
  fs.writeFileSync(t.desktop, '');
  const unreadable = await t.list();
  assert.equal(unreadable['cli-child'].parent, null);
  assert.equal(unreadable['cli-child'].title, 'T-01 Work');
});
