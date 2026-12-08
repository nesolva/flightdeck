// The states and the waiting list: never started, parked, why a roadmap is stuck, gates and child sessions.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { needsList } from '../src/cli/_needs.mjs';
import { main } from '../src/cli/_main.mjs';
import { createDaemon } from '../src/daemon/daemon.mjs';
import { dueNotifications } from '../src/daemon/notify.mjs';
import { openIndex } from '../src/index/db.mjs';
import { STATE_ORDER } from '../src/index/state.mjs';
import { settle } from '../src/index/query.mjs';

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.now();
const CONFIG = { staleDays: 3, notify: { states: ['asked', 'blocked', 'ready', 'stuck'], afterMinutes: 0 } };
const GATE = 'the user runs the build on Windows';
const ago = (days) => NOW - days * DAY;

const temps = [];
const daemons = [];
after(async () => {
  await Promise.all(daemons.map((daemon) => daemon.stop()));
  temps.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true }));
});
function tempDir() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fdeck-waits-')));
  temps.push(dir);
  return dir;
}

// Rows as the index gives them: [status, extra].
function roadmap(name, rows, { days = 0, sessions = [] } = {}) {
  const tasks = rows.map(([status, extra], ord) =>
    ({ ord, tid: `T-0${ord + 1}`, title: `Work ${ord + 1}`, status, prs: [], pulls: [], depends: '', detail: null, ...extra }));
  return {
    path: `/acme/${name}`, ref: `acme-api/${name}`, mtime: ago(days), tasks, questions: [], error: null, replaced: false,
    sessions: sessions.map((s) => ({ ...s, task: tasks[s.row] })),
  };
}
const stateOf = (...args) => settle([roadmap(...args)], CONFIG, NOW)[0].state;
const rows = (...statuses) => statuses.map((status) => [status]);
const on = (row, state, days = 0) => ({ row, state, lastEvent: new Date(ago(days)).toISOString() });
const pull = (number, days = 0) => ({
  number, state: 'OPEN', url: `acme-pull-${number}`, updatedAt: new Date(ago(days)).toISOString(), checks: { failing: [] },
});

test('states and waits: never started vs stalled', () => {
  const old = { days: 40 };
  assert.equal(stateOf('plan', rows('todo', 'todo'), old), 'idle');
  // A row that waits on another has not started either, and a dropped one delivered nothing.
  assert.equal(stateOf('plan', [['todo'], ['blocked', { depends: 'T-01' }], ['dropped']], old), 'idle');
  const [stalled] = settle([roadmap('plan', rows('merged', 'merged', 'merged', 'todo', 'todo'), old)], CONFIG, NOW);
  assert.deepEqual([stalled.state, stalled.quiet.inProgress], ['stuck', 0]);
  assert.equal(stateOf('plan', rows('integrated', 'todo'), old), 'stuck');
});

test('states and waits: parked', () => {
  assert.equal(stateOf('plan', rows('merged', 'deferred')), 'done');
  assert.equal(stateOf('plan', rows('merged', 'deferred', 'todo')), 'idle');
  // Nor does a parked row keep it open through its pull request or its questions.
  const parked = roadmap('plan', [['merged'], ['deferred', { pulls: [{ ...pull(4), checks: { failing: ['lint'] } }] }]]);
  settle([parked], CONFIG, NOW);
  assert.deepEqual([parked.state, needsList([parked], [])], ['done', []]);
});

test('states and waits: quiet', () => {
  const stuck = roadmap('plan', rows(...Array(5).fill('in progress')), { days: 20, sessions: [on(2, 'working', 20), on(3, 'ended', 20)] });
  stuck.tasks[0].pulls = [pull(1, 20)];
  stuck.tasks[1].pulls = [pull(2, 20)];
  const fine = roadmap('other', rows('in progress'));
  settle([stuck, fine], CONFIG, NOW);
  assert.equal(stuck.state, 'stuck');
  assert.deepEqual(stuck.quiet, { days: 20, inProgress: 5, withoutPull: 3, withoutSession: 4 });
  assert.equal(fine.quiet, null);
});

test('states and waits: gate', () => {
  const gated = { detail: { gate: GATE } };
  const listed = (rowList, sessions = []) => {
    const plan = roadmap('plan', rowList, { sessions });
    settle([plan], CONFIG, NOW);
    return [plan.state, needsList([plan], []).map((item) => item.kind)];
  };
  const waiting = roadmap('plan', [['in progress', gated]], { days: 20 });
  settle([waiting], CONFIG, NOW);
  assert.equal(waiting.state, 'needs you');
  assert.deepEqual(needsList([waiting], []),
    [{ priority: 2, kind: 'gate', ref: 'acme-api/plan', id: 'T-01', status: 'gate', title: 'Work 1', gate: GATE }]);
  assert.deepEqual(listed([['in progress', gated]], [on(0, 'working')]), ['in flight', []]);
  assert.deepEqual(listed([['in progress', gated]], [on(0, 'silent')]), ['in flight', []]);
  assert.deepEqual(listed([['in progress', gated]], [on(0, 'ended')]), ['needs you', ['gate']]);
  assert.deepEqual(listed([['in progress', { detail: { gate: 'none' } }]]), ['in flight', []]);
  assert.deepEqual(listed([['todo', gated]]), ['idle', []]);
  // Finished sessions and an open pull request: ready says it, once.
  assert.deepEqual(listed([['in progress', { ...gated, pulls: [pull(7)] }]], [on(0, 'ended')]), ['needs you', ['ready']]);
});

// A merged pull request the row names: `landed` when it reached the default branch.
const mergedPull = (number, landed, days = 0) => {
  const found = { ...pull(number, days), state: 'MERGED' };
  Object.defineProperty(found, 'landed', { value: landed });
  return found;
};

test('states and waits: a row its merged pull request overtook', () => {
  const late = (status, landed) => [status, { pulls: [mergedPull(1, landed)] }];
  // On the default branch: the row keeps nothing open, whatever it still reads.
  assert.equal(stateOf('plan', [['merged'], late('in progress', true), late('todo', true), late('integrated', true)]), 'done');
  assert.equal(stateOf('plan', [late('blocked', true), late('changes asked', true)]), 'done');
  // Merged into a release branch that is not on the default branch yet: delivered, but not shipped and not running.
  assert.equal(stateOf('plan', [['merged'], late('in progress', false)]), 'unknown');
  assert.equal(stateOf('plan', [late('todo', false), ['todo']]), 'unknown');
  assert.equal(stateOf('plan', [late('integrated', false)]), 'unknown');
  const quiet = roadmap('plan', [late('in progress', false), ['in progress']], { days: 20 });
  quiet.tasks[0].pulls[0].updatedAt = new Date(ago(20)).toISOString();
  settle([quiet], CONFIG, NOW);
  assert.deepEqual([quiet.state, quiet.quiet.inProgress], ['stuck', 1]);
  // Another row still running keeps it in flight, and a pull request that may be open decides nothing.
  assert.equal(stateOf('plan', [late('in progress', true), ['in progress']]), 'in flight');
  assert.equal(stateOf('plan', [['in progress', { pulls: [mergedPull(1, true), pull(2)] }]]), 'in flight');
  assert.equal(stateOf('plan', [['in progress', { pulls: [mergedPull(1, true)], pullsIncomplete: true }]]), 'in flight');
  // Nor does it close under a session that still works on it, or beside an open pull request a session found.
  assert.equal(stateOf('plan', [late('in progress', true)], { sessions: [on(0, 'working')] }), 'in flight');
  assert.equal(stateOf('plan', [late('in progress', true)], { sessions: [on(0, 'silent')] }), 'in flight');
  assert.equal(stateOf('plan', [['in progress', { pulls: [mergedPull(1, true), { ...pull(2), viaSession: true }] }]]), 'in flight');
  // What the user was asked for stays asked: a row that reads `needs you` is not second-guessed.
  const asked = roadmap('plan', [late('needs you', true), late('blocked', true)]);
  settle([asked], CONFIG, NOW);
  assert.deepEqual([asked.state, needsList([asked], []).map((item) => item.id)], ['needs you', ['T-01']]);
});

test('states and waits: order', () => {
  assert.ok(STATE_ORDER.indexOf('in flight') < STATE_ORDER.indexOf('stuck'));
  const sorted = settle([roadmap('old', rows('merged', 'todo'), { days: 9 }), roadmap('new', rows('in progress'))], CONFIG, NOW);
  assert.deepEqual(sorted.map((r) => r.state), ['in flight', 'stuck']);
});

const session = (sessionId, state, { reason = null, parent = null } = {}) => ({
  tool: 'claude', sessionId, state, reason, title: `${sessionId} work`, roadmap: null, task: null,
  parent: parent === null ? null : { id: parent || null, title: 'acme parent' },
});
const asks = (id, parent) => session(id, 'waiting', { reason: 'asked', parent });
const shape = (sessions, roadmaps = []) =>
  needsList(roadmaps, sessions).map((i) => `${i.sessionId ?? i.id} ${i.status}${i.parent ? ` <${i.parent.id}` : ''}`);

test('states and waits: children', () => {
  const parent = session('boss', 'working');
  assert.deepEqual(shape([asks('kid', 'boss'), parent]), ['boss child asked', 'kid asked <boss']);
  // Ended, archived (not listed) or unknown: nobody to answer it there.
  assert.deepEqual(shape([asks('kid', 'boss'), session('boss', 'ended')]), ['kid asked']);
  assert.deepEqual(shape([asks('kid', 'boss')]), ['kid asked']);
  assert.deepEqual(shape([asks('kid', ''), parent]), ['kid asked']);
  assert.deepEqual(shape([session('kid', 'permission', { parent: 'boss' }), parent]), ['kid permission']);
  // A parent that asks keeps its own line; a grandchild goes under its own parent.
  assert.deepEqual(shape([asks('kid', 'boss'), asks('boss')]), ['boss asked', 'kid asked <boss']);
  assert.deepEqual(shape([asks('kid', 'mid'), session('mid', 'working', { parent: 'boss' }), parent]),
    ['boss child asked', 'mid child asked <boss', 'kid asked <mid']);
  assert.deepEqual(shape([asks('a', 'b'), asks('b', 'a')]).sort(), ['a asked <b', 'b asked']);
  // The parent line ranks as its child: after a permission, before a row that is blocked.
  const blocked = roadmap('plan', rows('blocked'));
  settle([blocked], CONFIG, NOW);
  assert.deepEqual(shape([asks('kid', 'boss'), parent, session('other', 'permission')], [blocked]),
    ['other permission', 'boss child asked', 'kid asked <boss', 'T-01 blocked']);
});

test('states and waits: notify', async () => {
  const gated = roadmap('gated', [['in progress', { detail: { gate: GATE } }]]);
  const stuck = roadmap('stuck', rows('merged', 'todo'), { days: 20 });
  settle([gated, stuck], CONFIG, NOW);
  const db = await openIndex(tempDir());
  const due = dueNotifications(db, { sessions: [], roadmaps: [gated, stuck] }, { config: CONFIG, now: NOW });
  db.close();
  assert.deepEqual(due.map((each) => [each.state, each.note.subtitle]), [['stuck', 'acme-api/stuck']]);
});

const write = (file, content) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content));
};

// A temp home and records folder, one repo with a gated row and a stalled plan. No `gh`: PATH is empty.
async function workspace() {
  const base = tempDir();
  const root = path.join(base, 'projects');
  const repo = path.join(root, 'acme-api');
  write(path.join(repo, '.git', 'config'), '[remote "origin"]\n\turl = https://github.com/acme/acme-api.git\n');
  write(path.join(repo, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  const plan = (name, table) => {
    const file = path.join(repo, 'docs', name, 'ROADMAP.md');
    write(file, `# ${name}: roadmap\n\n## Phases and tasks\n| Task | Repo | Status | PR |\n|---|---|---|---|\n${table}`);
    return file;
  };
  plan('build', '| [T-01](tasks/T-01.md) Package | acme-api | in progress | |\n');
  write(path.join(repo, 'docs', 'build', 'tasks', 'T-01.md'), `# T-01: Package\n\n- **Gate:** ${GATE}\n\n## Goal\nShip.\n`);
  const old = new Date(ago(20));
  fs.utimesSync(plan('later', '| B-01 First | acme-api | merged | |\n| B-02 Rest | acme-api | todo | |\n'), old, old);
  const home = path.join(base, 'home');
  write(path.join(home, 'config.json'), { roots: [root] });
  const desktop = path.join(base, 'desktop');
  const env = { FLIGHTDECK_HOME: home, FLIGHTDECK_DESKTOP_SESSIONS: desktop, PATH: path.join(base, 'bin') };
  const run = async (...argv) => {
    let out = '';
    const code = await main(argv, { env, cwd: repo, stdout: { write: (t) => (out += t) }, stderr: { write() {} } });
    return { code, out };
  };
  const hook = (id, over) => {
    const at = new Date().toISOString();
    write(path.join(home, 'sessions', `claude-${id}.json`), {
      tool: 'claude', sessionId: id, state: 'working', reason: null, pending: false, since: at, lastEvent: at,
      cwd: base, title: null, ...over,
    });
  };
  // A session with no task, and the one it started, which asks.
  const dispatched = () => {
    write(path.join(desktop, 'a', 'local_acme-boss.json'), { cliSessionId: 'acme-boss', title: 'Dispatch acme' });
    write(path.join(desktop, 'a', 'local_acme-kid.json'), {
      cliSessionId: 'acme-kid', title: 'Acme worker', spawnedFrom: { sessionId: 'local_acme-boss' },
    });
    hook('acme-boss', {});
    hook('acme-kid', { state: 'waiting', reason: 'asked' });
  };
  assert.equal((await run('reindex')).code, 0);
  return { env, run, hook, dispatched };
}

const jsonLines = (out) => out.trim().split('\n').map((line) => JSON.parse(line));

test('states and waits: cli', async () => {
  const t = await workspace();
  t.dispatched();
  const text = await t.run('waiting');
  assert.equal(text.code, 0);
  assert.deepEqual(text.out.trim().split('\n'), [
    'child asked  no task  claude acme-bos: Dispatch acme',
    '  asked      no task  claude acme-kid: Acme worker',
    `gate       acme-api/build:T-01  ${GATE}`,
  ]);
  const json = jsonLines((await t.run('waiting', '--json')).out);
  assert.deepEqual(json.map((i) => [i.kind, i.status, i.parent, i.gate]), [
    ['session', 'child asked', undefined, undefined],
    ['session', 'asked', { id: 'acme-boss', title: 'Dispatch acme' }, undefined],
    ['gate', 'gate', undefined, GATE],
  ]);
  // Plain `fdeck` prints the same list.
  assert.deepEqual((await t.run()).out.split('\n').slice(0, 3), text.out.split('\n').slice(0, 3));
});

// A real daemon serving, not ticking.
async function board(env) {
  const daemon = createDaemon({ env, notify: async () => {} });
  daemons.push(daemon);
  assert.equal((await daemon.open()).ok, true);
  const { port } = await daemon.serve({ isOwnPeer: async () => true });
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: '/api/board', agent: false }, (res) => {
      let text = '';
      res.on('data', (chunk) => (text += chunk));
      res.on('end', () => resolve(JSON.parse(text)));
    }).on('error', reject);
  });
}

test('states and waits: server passes through', async () => {
  const t = await workspace();
  t.dispatched();
  const { needsYou, cards, staleDays } = await board(t.env);
  assert.equal(staleDays, 3);
  assert.deepEqual(needsYou.find((i) => i.kind === 'gate').gate, GATE);
  const child = needsYou.find((i) => i.status === 'asked');
  assert.deepEqual(child.parent, { id: 'acme-boss', title: 'Dispatch acme' });
  assert.equal(needsYou[needsYou.indexOf(child) - 1].session, 'claude:acme-boss');
  assert.deepEqual(Object.fromEntries(cards.map((c) => [c.ref, c.quiet])), {
    'acme-api/build': null,
    'acme-api/later': { days: 20, inProgress: 0, withoutPull: 0, withoutSession: 0 },
  });
});

test('states and waits: no collectors', async () => {
  // No records folder and no gh.
  const t = await workspace();
  t.hook('acme-kid', { state: 'waiting', reason: 'asked', title: 'Acme worker' });
  const { code, out } = await t.run('waiting', '--json');
  assert.equal(code, 0);
  const items = jsonLines(out);
  assert.deepEqual(items.map((i) => i.kind), ['session', 'gate']);
  assert.ok(items.every((i) => !('parent' in i)));
  const states = jsonLines((await t.run('roadmaps', '--json')).out).map((r) => [r.ref, r.state]);
  assert.deepEqual(states, [['acme-api/build', 'needs you'], ['acme-api/later', 'stuck']]);
});
