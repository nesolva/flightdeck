// Which sessions `fdeck closed` calls finished. The rules run on synthetic objects; the command runs on a temp home,
// records folder and git repo, with no `gh` to ask.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { finishedSessions } from '../src/cleanup/finished.mjs';
import { main } from '../src/cli/_main.mjs';
import { parseRecord } from '../src/index/desktop.mjs';
import { targetKey } from '../src/index/snoozes.mjs';

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse('2026-05-20T12:00:00Z');
const ago = (days) => new Date(NOW - days * DAY).toISOString();
const REPO = 'github.com/acme/acme-api';

const row = (ord, tid, status, more = {}) => ({ ord, tid, status, prs: [], detail: null, ...more });
const roadmap = (slug, tasks, more = {}) => ({
  path: `/work/${slug}/ROADMAP.md`, ref: `acme-api/${slug}`, slug, identity: REPO, state: 'in flight', error: null,
  replaced: false, mtime: NOW - DAY, tasks, ...more,
});
const session = (title, more = {}) => ({
  candidate: true, sessionId: title, identity: REPO, title, branch: null, createdAt: NOW - 3 * DAY, prStates: null,
  state: 'ended', reason: null, pending: false, since: ago(3), lastEvent: ago(3), cwd: '/work/acme-api', ...more,
});

async function finished(sessions, roadmaps = [], more = {}) {
  const found = await finishedSessions({ sessions, roadmaps, changed: () => false, now: NOW, ...more });
  return Object.fromEntries(found.map((f) => [f.session.sessionId, `${f.certainty}: ${f.reason}`]));
}

test('finished rule (a): the row is closed, integrated or landed, not merely open', async () => {
  const landed = { state: 'MERGED', landed: true };
  const plan = roadmap('checkout', [
    row(0, 'T-01', 'merged'), row(1, 'T-02', 'integrated'), row(2, 'T-03', 'in progress', { pulls: [landed] }),
    row(3, 'T-04', 'in progress', { pulls: [{ ...landed, landed: false }] }), row(4, 'T-05', 'in progress'),
  ]);
  const found = await finished(['T-01 Cart', 'T-02 Pay', 'T-03 Tax', 'T-04 Mail', 'T-05 Log'].map((t) => session(t)), [plan]);
  assert.deepEqual(Object.keys(found), ['T-01 Cart', 'T-02 Pay', 'T-03 Tax']);
});

test('finished rule (a): a finished roadmap counts only for a session older than its last change', async () => {
  const done = roadmap('old', [row(0, 'T-01', 'merged')], { state: 'done', mtime: NOW - 5 * DAY });
  const older = session('T-01 Cart', { createdAt: NOW - 9 * DAY });
  const newer = session('T-01 Other work', { createdAt: NOW - DAY });
  assert.deepEqual(Object.keys(await finished([older, newer], [done])), ['T-01 Cart']);
  // A running roadmap with the same id: the title may mean its open row.
  const running = [roadmap('new', [row(0, 'T-01', 'todo')]), roadmap('next', [row(0, 'T-01', 'todo')])];
  assert.deepEqual(await finished([older], [done, ...running]), {});
});

test('finished rule (b): a later session of the same task and repo replaces the earlier one', async () => {
  const plan = roadmap('checkout', [row(0, 'T-01', 'in progress'), row(1, 'T-02', 'in progress')]);
  const first = session('T-01 Cart', { createdAt: NOW - 5 * DAY });
  const later = session('T-01 Cart again', { createdAt: NOW - 4 * DAY });
  const found = await finished([first, later, session('T-02 Pay')], [plan]);
  assert.deepEqual(found, { 'T-01 Cart': 'proven: a later session took T-01' });
  // Another task, or the same id in another repo, replaces nothing.
  const elsewhere = { ...later, identity: 'github.com/acme/globex-web' };
  assert.deepEqual(await finished([first, elsewhere, session('T-02 Pay')], [plan]), {});
  // The later one still counts once it is archived, though it can no longer be listed.
  assert.deepEqual(Object.keys(await finished([first, { ...later, candidate: false }], [plan])), ['T-01 Cart']);
});

test('finished rule (c): a ship step whose rows have moved on', async () => {
  const at = (slug, statuses, more) => roadmap(slug, statuses.map((s, i) => row(i, `T-0${i + 1}`, s)), more);
  const plans = [
    at('sent', ['in progress', 'blocked']), at('unsent', ['in progress', 'todo']),
    at('joined', ['integrated', 'merged']), at('joining', ['integrated', 'in progress']),
    at('shipped', ['merged'], { state: 'done' }), at('shipping', ['integrated']),
  ];
  const titles = ['dispatch sent p1: T-01', 'dispatch unsent p1: T-02', 'integrate joined p1: T-01', 'integrate joining p1: T-01',
    'release shipped p1: all', 'release shipping p1: all', 'status joined p1: all'];
  const found = await finished(titles.map((t) => session(t)), plans);
  assert.deepEqual(Object.keys(found), ['dispatch sent p1: T-01', 'integrate joined p1: T-01', 'release shipped p1: all']);
});

test('finished rule (d): all its pull requests are merged or closed; an open one among merged ones is not finished', async () => {
  const sessions = [
    session('all over', { prStates: ['MERGED', 'CLOSED', 'MERGED'] }),
    session('one open', { prStates: ['MERGED', 'OPEN', 'MERGED'] }),
    session('one unknown', { prStates: ['MERGED', 'UNKNOWN'] }),
    session('none', { prStates: [] }),
    session('no list'),
  ];
  assert.deepEqual(Object.keys(await finished(sessions)), ['all over']);
});

test('finished rule likely: a ship step whose roadmap is gone, quiet for 2 days', async () => {
  const sessions = [
    session('integrate gone p1: T-01'),
    session('dispatch gone p1: T-01', { since: ago(1), lastEvent: ago(1) }),
    session('release checkout p1: all', { identity: 'github.com/acme/globex-web' }),
  ];
  const found = await finished(sessions, [roadmap('checkout', [row(0, 'T-01', 'todo')])]);
  assert.deepEqual(found, {
    'integrate gone p1: T-01': 'likely: no roadmap "gone" is indexed any more, and it has been quiet for 2 days',
  });
});

const over = (more) => session('T-01 Cart', { prStates: ['MERGED'], ...more });
const PLAN = roadmap('checkout', [row(0, 'T-01', 'merged'), row(1, 'T-02', 'todo')]);

test('finished never: working, silent or waiting on the user, whatever rule it meets', async () => {
  const held = [
    { state: 'working' }, { state: 'silent' }, { state: 'permission' }, { state: 'waiting', reason: 'asked' },
    { state: 'waiting', reason: 'done', pending: true },
  ];
  for (const state of held) assert.deepEqual(await finished([over(state)], [PLAN]), {}, JSON.stringify(state));
  assert.equal(Object.keys(await finished([over({ state: 'waiting', reason: 'done' })], [PLAN])).length, 1);
});

test('finished never: snoozed or pinned, by itself, its row or its roadmap', async () => {
  const targets = [
    { kind: 'session', tool: 'claude', sessionId: 'T-01 Cart' }, { kind: 'task', path: PLAN.path, tid: 'T-01' },
    { kind: 'roadmap', path: PLAN.path },
  ];
  for (const target of targets) {
    assert.deepEqual(await finished([over()], [PLAN], { keys: new Set([targetKey(target)]) }), {}, target.kind);
  }
  const other = new Set([targetKey({ kind: 'task', path: PLAN.path, tid: 'T-02' })]);
  assert.equal(Object.keys(await finished([over()], [PLAN], { keys: other })).length, 1);
});

test('finished never: a worktree with changes, or one that could not be read', async () => {
  const broken = () => {
    throw new Error('git is not there');
  };
  for (const changed of [() => true, broken, async () => Promise.reject(new Error('gone'))]) {
    assert.deepEqual(await finished([over()], [PLAN], { changed }), {});
  }
  // Only sessions that would be listed have their worktree looked at.
  const asked = [];
  await finished([over(), session('T-02 Pay', { cwd: '/work/other' })], [PLAN], { changed: (cwd) => asked.push(cwd) && false });
  assert.deepEqual(asked, ['/work/acme-api']);
});

test('finished record: the pull request states and the creation date are read, and nothing else of them', () => {
  const record = parseRecord(JSON.stringify({
    cliSessionId: 'cli-1', createdAt: 1234,
    prs: [
      { state: 'MERGED', url: 'x', branch: 'y' }, { state: 'OPEN', onlySeen: true }, { state: 'MERGED', onlySeen: true },
      { state: 'CLOSED', notOwnRead: true }, { state: 'DRAFT?' },
    ],
  }));
  assert.equal(record.createdAt, 1234);
  assert.deepEqual(record.prStates, ['MERGED', 'OPEN', 'UNKNOWN']);
});

test('finished record: a record without those fields reads as before', () => {
  for (const source of ['{"cliSessionId":"cli-1","title":"T-01"}', '{"createdAt":"then","prs":"none"}', 'half']) {
    const { createdAt, prStates } = parseRecord(source);
    assert.deepEqual([createdAt, prStates], [null, null], source);
  }
});

const temps = [];
after(() => temps.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true })));

const write = (file, content) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof content === 'string' ? content : `${JSON.stringify(content)}\n`);
};

// A temp home and records folder, and `acme-api`: a clean main checkout with a plan, one dirty worktree and a folder
// that is not a repo.
function setup() {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fdeck-finished-')));
  temps.push(base);
  const home = path.join(base, 'home');
  const desktop = path.join(base, 'desktop');
  const root = path.join(base, 'projects');
  const api = path.join(root, 'acme-api');
  const dirty = path.join(base, 'dirty-tree');
  const env = {
    FLIGHTDECK_HOME: home, FLIGHTDECK_DESKTOP_SESSIONS: desktop, PATH: '/usr/bin:/bin',
    GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
  };
  const git = (...args) => execFileSync('git', ['-C', api, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args],
    { env, stdio: 'ignore' });
  write(path.join(api, 'docs', 'plan', 'ROADMAP.md'),
    '# Checkout\n\n## Phases and tasks\n| Task | Repo | Status | PR |\n|---|---|---|---|\n'
    + '| T-01 Cart | acme-api | merged | |\n| T-02 Pay | acme-api | in progress | |\n');
  git('init', '-q', '-b', 'main');
  git('add', '.');
  git('commit', '-qm', 'plan');
  git('worktree', 'add', '-q', '-b', 'feat/dirty', dirty);
  write(path.join(dirty, 'notes.txt'), 'not committed\n');
  fs.mkdirSync(path.join(base, 'loose'));

  const fdeck = async (...argv) => {
    let out = '';
    let err = '';
    const code = await main(argv, {
      env, cwd: base, stdout: { write: (text) => (out += text) }, stderr: { write: (text) => (err += text) },
    });
    return { code, out, err };
  };
  const add = (id, title, { cwd = api, record = {}, hook = {} } = {}) => {
    const at = new Date(Date.now() - 5 * DAY).toISOString();
    write(path.join(home, 'sessions', `claude-${id}.json`), {
      tool: 'claude', sessionId: id, state: 'ended', reason: null, pending: false, askedFlag: false, since: at,
      lastEvent: at, cwd, title: null, transcriptPath: null, ...hook,
    });
    write(path.join(desktop, 'account', 'org', `local_${id}.json`), {
      cliSessionId: id, title, cwd, originCwd: api, isArchived: false, createdAt: Date.now() - 6 * DAY, ...record,
    });
  };
  const list = async (...argv) => {
    const { code, out, err } = await fdeck('closed', '--json', ...argv);
    assert.ok(code === 0 || code === 3, err);
    return out.trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
  };
  const index = async () => assert.equal((await fdeck('reindex', '--root', root)).code, 0);
  return { base, api, dirty, add, fdeck, list, index };
}

test('finished cli: today\'s fields plus reason and certainty, likely ones only with --likely, 3 when there is none', async () => {
  const t = setup();
  await t.index();
  const none = await t.fdeck('closed');
  assert.deepEqual([none.code, none.out], [3, 'no finished session left to archive\n']);

  t.add('done', 'T-01 Cart');
  t.add('gone-tree', 'Old worker', { cwd: path.join(t.base, 'removed-worktree'), record: { prs: [{ state: 'MERGED' }] } });
  t.add('orphan', 'integrate forgotten p1: T-09');
  // Each of these meets a rule and is held back by what is true of it.
  t.add('in-dirty', 'T-01 Cart, dirty', { cwd: t.dirty, record: { createdAt: Date.now() - 7 * DAY } });
  t.add('in-loose', 'Loose chat', { cwd: path.join(t.base, 'loose'), record: { prs: [{ state: 'MERGED' }] } });
  t.add('busy', 'Busy', { record: { prs: [{ state: 'MERGED' }] }, hook: { state: 'working', since: new Date().toISOString(), lastEvent: new Date().toISOString() } });
  t.add('archived', 'T-01 Cart, archived', { record: { isArchived: true, createdAt: Date.now() - 8 * DAY } });
  t.add('pinned', 'Pinned', { record: { prs: [{ state: 'MERGED' }] } });
  t.add('open-pr', 'Open', { record: { prs: [{ state: 'MERGED' }, { state: 'OPEN' }] } });
  assert.equal((await t.fdeck('pin', 'claude:pinned')).code, 0);

  const proven = await t.list();
  assert.deepEqual(proven.map((s) => s.sessionId).sort(), ['done', 'gone-tree']);
  const done = proven.find((s) => s.sessionId === 'done');
  assert.deepEqual(done, {
    type: 'session', tool: 'claude', sessionId: 'done', desktopId: 'local_done', title: 'T-01 Cart', cwd: t.api,
    task: 'acme-api/plan:T-01', closedAt: null, reason: 'row T-01 is merged', certainty: 'proven',
  });

  const every = await t.list('--likely');
  assert.deepEqual(every.filter((s) => s.certainty === 'likely').map((s) => s.sessionId), ['orphan']);
  assert.match((await t.fdeck('closed', '--likely')).out, /local_orphan {2}- {2}integrate forgotten p1: T-09 {2}\(likely: no roadmap/);
  // Listing hides nothing: the board still shows them.
  assert.ok((await t.fdeck('sessions', '--all', '--json')).out.includes('"sessionId":"done"'));
});
