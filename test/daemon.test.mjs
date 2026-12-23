import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { daemonBeat, writeBeat } from '../src/collect/keeper.mjs';
import { main } from '../src/cli/_main.mjs';
import { createDaemon, runDaemon } from '../src/daemon/daemon.mjs';
import { LABEL, agentStatus, installAgent, plistPath, plistText, uninstallAgent } from '../src/daemon/launchd.mjs';
import { recordChanged } from '../src/daemon/freshness.mjs';
import { changesIndex } from '../src/daemon/watch.mjs';
import { openIndex } from '../src/index/db.mjs';
import { globMatcher } from '../src/index/glob.mjs';
import { addSnooze, compare, fingerprint, wakeAt } from '../src/index/snoozes.mjs';
import { roadmapId } from '../src/server/views.mjs';

const MINUTE = 60 * 1000;
const temps = [];
after(() => temps.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true })));

function tempDir() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fdeck-')));
  temps.push(dir);
  return dir;
}

const write = (file, content) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content));
};

const roadmapText = (rows, questions = []) => `# Checkout: roadmap

## Phases and tasks
| Task | Repo | Status | PR |
|---|---|---|---|
${rows.map(([id, status]) => `| [${id}](tasks/${id}.md) Work ${id} | acme-api | ${status} | |`).join('\n')}

## Open questions
${questions.map((q) => `- ${q}`).join('\n')}
`;

// `gh` as a script that prints a file the test can change, and counts its calls.
function stubGh() {
  const dir = tempDir();
  const set = (pulls) => write(path.join(dir, 'pulls.json'), pulls);
  const broken = (on) => (on ? write(path.join(dir, 'broken'), '') : fs.rmSync(path.join(dir, 'broken'), { force: true }));
  write(path.join(dir, 'gh'),
    `#!/bin/sh\necho call >> '${dir}/calls'\n[ -f '${dir}/broken' ] && exit 1\n/bin/cat '${dir}/pulls.json'\n`);
  fs.chmodSync(path.join(dir, 'gh'), 0o755);
  set([]);
  const calls = () => (fs.existsSync(path.join(dir, 'calls')) ? fs.readFileSync(path.join(dir, 'calls'), 'utf8').trim().split('\n').length : 0);
  return { PATH: dir, set, broken, calls };
}

// One repo, `acme-api`, with one roadmap, indexed. Neither gh nor localci is on the PATH unless a stub is given.
async function workspace(rows = [['T-01', 'blocked'], ['T-02', 'in progress']], { gh, questions } = {}) {
  const base = tempDir();
  const root = path.join(base, 'projects');
  const repo = path.join(root, 'acme-api');
  write(path.join(repo, '.git', 'config'), '[remote "origin"]\n\turl = https://github.com/acme/acme-api.git\n');
  write(path.join(repo, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  const plan = path.join(repo, 'docs', 'plan');
  const setRows = (next) => write(path.join(plan, 'ROADMAP.md'), roadmapText(next, questions));
  setRows(rows);
  for (const [id] of rows) write(path.join(plan, 'tasks', `${id}.md`), `# ${id}\n\n- **Branch:** feat/${id}\n`);
  const home = path.join(base, 'home');
  write(path.join(home, 'config.json'), { roots: [root] });
  const env = { FLIGHTDECK_HOME: home, FLIGHTDECK_DESKTOP_SESSIONS: path.join(base, 'desktop'), PATH: gh?.PATH ?? tempDir() };
  const fdeck = async (...argv) => {
    let out = '';
    const code = await main(argv, { env, cwd: root, stdout: { write: (t) => (out += t) }, stderr: { write: () => {} } });
    return { code, out, lines: out.split('\n').filter(Boolean) };
  };
  assert.equal((await fdeck('reindex')).code, 0);
  const waiting = async (...argv) =>
    (await fdeck('waiting', '--json', ...argv)).lines.map(JSON.parse)
      .map((item) => `${item.status ?? item.kind} ${item.id ?? item.sessionId ?? '-'}`);
  const session = (id, over = {}) => {
    const since = over.since ?? new Date().toISOString();
    write(path.join(home, 'sessions', `claude-${id}.json`), {
      tool: 'claude', sessionId: id, state: 'waiting', reason: 'asked', pending: false, since, lastEvent: since,
      cwd: base, title: null, ...over,
    });
  };
  const database = () => openIndex(home);
  const forgetCache = async () => (await database()).exec("DELETE FROM cache WHERE key NOT LIKE 'daemon:%'");
  return { base, root, repo, plan, home, env, fdeck, waiting, session, setRows, database, forgetCache };
}

const pull = (number, headRefName, checks = []) => ({
  number, headRefName, baseRefName: 'main', title: `PR ${number}`, body: '', state: 'OPEN', isDraft: false,
  mergedAt: null, updatedAt: new Date().toISOString(), url: `https://github.com/acme/acme-api/pull/${number}`,
  reviewDecision: '', statusCheckRollup: checks.map((name) => ({ name, conclusion: 'FAILURE' })),
});

test('timed snoozes wake after an hour, or at 9:00 the next day or the next Monday', () => {
  const at = (...parts) => new Date(...parts).getTime();
  assert.equal(wakeAt('1h', at(2026, 0, 5, 23, 30)), at(2026, 0, 6, 0, 30));
  // Even at 2am, tomorrow is the next date. The month and the year roll over.
  assert.equal(wakeAt('tomorrow', at(2026, 0, 5, 2, 0)), at(2026, 0, 6, 9));
  assert.equal(wakeAt('tomorrow', at(2026, 11, 31, 18, 0)), at(2027, 0, 1, 9));
  // 2026-01-05 is a Monday: from a Monday it is a week away, even before 9.
  assert.equal(wakeAt('monday', at(2026, 0, 5, 8, 0)), at(2026, 0, 12, 9));
  assert.equal(wakeAt('monday', at(2026, 0, 4, 23, 0)), at(2026, 0, 5, 9));
  assert.equal(wakeAt('monday', at(2026, 0, 6, 10, 0)), at(2026, 0, 12, 9));
  assert.equal(wakeAt('change', at(2026, 0, 6)), null);
});

test('a snooze hides an item until it is woken or its time passes, and survives a reindex with the pins', async () => {
  const ws = await workspace();
  assert.deepEqual(await ws.waiting(), ['blocked T-01']);

  assert.equal((await ws.fdeck('snooze', 'T-01', '1h')).code, 0);
  assert.deepEqual(await ws.waiting(), []);
  assert.equal((await ws.fdeck('waiting')).code, 3);
  await ws.fdeck('pin', 'T-02');
  fs.utimesSync(path.join(ws.plan, 'ROADMAP.md'), new Date(), new Date(Date.now() + MINUTE));
  await ws.fdeck('reindex');
  assert.deepEqual(await ws.waiting(), []);
  assert.match((await ws.fdeck('snoozed')).out, /^acme-api\/plan:T-01 {2}now: blocked {2}wakes \w{3} \d{4}-\d\d-\d\d \d\d:\d\d$/m);
  assert.match((await ws.fdeck('pin')).out, /^acme-api\/plan:T-02 {2}task$/m);

  assert.equal((await ws.fdeck('unsnooze', 'acme-api/plan:T-01')).code, 0);
  assert.deepEqual(await ws.waiting(), ['blocked T-01']);
  assert.equal((await ws.fdeck('unsnooze', 'T-01')).code, 1);

  // An hour on, it is back and the snooze is gone.
  addSnooze(await ws.database(), {
    target: { kind: 'task', path: path.join(ws.plan, 'ROADMAP.md'), tid: 'T-01' }, label: 'acme-api/plan:T-01', mode: '1h',
  }, Date.now() - 61 * MINUTE);
  assert.deepEqual(await ws.waiting(), ['blocked T-01']);
  assert.equal((await ws.fdeck('snoozed')).code, 3);
});

test('a change snooze wakes when the row or the task file changes, and stays awake if it changes back', async () => {
  const ws = await workspace();
  await ws.fdeck('snooze', 'T-01', 'change');
  assert.deepEqual(await ws.waiting(), []);
  // Another row moving is not this task changing.
  ws.setRows([['T-01', 'blocked'], ['T-02', 'integrated']]);
  await ws.fdeck('reindex');
  assert.deepEqual(await ws.waiting(), []);

  ws.setRows([['T-01', 'needs you'], ['T-02', 'integrated']]);
  await ws.fdeck('reindex');
  assert.deepEqual(await ws.waiting(), ['needs you T-01']);
  ws.setRows([['T-01', 'blocked'], ['T-02', 'integrated']]);
  await ws.fdeck('reindex');
  assert.deepEqual(await ws.waiting(), ['blocked T-01']);

  // The task file counts at once, before anything reindexes it.
  await ws.fdeck('snooze', 'T-01', 'change');
  assert.deepEqual(await ws.waiting(), []);
  fs.utimesSync(path.join(ws.plan, 'tasks', 'T-01.md'), new Date(), new Date(Date.now() + MINUTE));
  assert.deepEqual(await ws.waiting(), ['blocked T-01']);
});

test('losing gh never wakes a change snooze; a check that starts failing does', async () => {
  const gh = stubGh();
  gh.broken(true);
  const ws = await workspace([['T-02', 'in progress']], { gh });
  // Set while gh cannot be read: its first reading is the baseline, not a change.
  await ws.fdeck('snooze', 'T-02', 'change');
  const reread = async () => {
    await ws.forgetCache();
    await ws.waiting();
    return (await ws.fdeck('snoozed')).code === 0 ? 'snoozed' : 'awake';
  };
  gh.broken(false);
  gh.set([pull(2, 'feat/T-02')]);
  assert.equal(await reread(), 'snoozed');
  gh.broken(true);
  assert.equal(await reread(), 'snoozed');
  gh.broken(false);
  assert.equal(await reread(), 'snoozed');
  gh.set([pull(2, 'feat/T-02', ['lint'])]);
  assert.equal(await reread(), 'awake');
  assert.deepEqual(await ws.waiting(), ['failing T-02']);
});

test('a change snooze ignores localci coming and going, and wakes for what gh or a local failure says', () => {
  const target = { kind: 'task', path: '/plan/ROADMAP.md', tid: 'T-01' };
  const read = ({ state = 'OPEN', checks = [], local = [], localKnown = true } = {}) => {
    const open = { repo: 'acme-api', number: 4, state, reviewDecision: '', checks: { failing: checks }, localFailing: local };
    const task = { tid: 'T-01', ord: 1, status: 'in progress', title: 'Pay', file: null, raw_status: 'in progress', pulls: [open] };
    const roadmap = {
      path: target.path, ref: 'acme-api/plan', tasks: [task], questions: [], releasePulls: [], ghKnown: true, localKnown,
      sessions: [{ tool: 'claude', sessionId: 's', task: { ord: 1 }, state: 'ended', reason: null, since: 'then' }],
    };
    return fingerprint(target, { roadmaps: [roadmap], sessions: roadmap.sessions });
  };
  const woke = (before, after) => compare(before, after).woke;
  const base = read();
  // The gh part keeps the shape it had: the pull requests, then the tasks that are ready.
  assert.equal(base.gh, JSON.stringify([[JSON.stringify(['acme-api', 4, 'OPEN', '', []])], ['T-01']]));

  // localci gone, or back with a failure that is not new to the pull request's gh facts.
  assert.equal(woke(base, read({ localKnown: false })), false);
  assert.equal(woke(base, read({ local: ['unit'] })), true);
  const failingLocally = read({ local: ['unit'] });
  assert.equal(woke(failingLocally, read({ localKnown: false })), false);
  assert.equal(woke(failingLocally, read({ local: ['unit'] })), false);
  // The gh part says the same with or without a local failure.
  assert.equal(failingLocally.gh, base.gh);
  assert.equal(read({ localKnown: false }).gh, base.gh);

  // What gh says still wakes it.
  assert.equal(woke(base, read({ checks: ['lint'] })), true);
  assert.equal(woke(base, read({ state: 'MERGED' })), true);
  assert.equal(woke(read({ checks: ['lint'] }), read({ checks: [] })), true);
});

test('losing gh shows no conflict, notifies nothing more, repeats nothing and wakes no snooze', async () => {
  const gh = stubGh();
  gh.set([pull(1, 'feat/T-01'), pull(2, 'feat/T-02', ['lint'])]);
  const ws = await workspace([['T-01', 'blocked'], ['T-02', 'todo']], { gh });
  write(path.join(ws.home, 'config.json'), { roots: [ws.root], notify: { states: ['blocked', 'failing'], afterMinutes: 5 } });
  const conflicts = async () =>
    (await ws.fdeck('show', 'acme-api/plan', '--json')).lines.map(JSON.parse)
      .filter((o) => o.type === 'task-row').map((o) => o.conflict);
  assert.deepEqual(await conflicts(), ['open', 'open']);
  const daemon = await daemonAt(ws);
  assert.deepEqual(await daemon.at(0), []);
  assert.deepEqual((await daemon.at(5)).sort(), ['A task is blocked: Work T-01', 'Failing check: Work T-02']);
  await ws.fdeck('snooze', 'T-01', 'change');

  const asleep = async () => (await ws.fdeck('snoozed')).code === 0;
  gh.broken(true);
  await ws.forgetCache();
  assert.deepEqual(await conflicts(), [null, null]);
  assert.deepEqual(await daemon.at(6), []);
  assert.deepEqual(await daemon.at(30), []);
  assert.equal(await asleep(), true);
  gh.broken(false);
  await ws.forgetCache();
  assert.deepEqual(await conflicts(), ['open', 'open']);
  assert.deepEqual(await daemon.at(40), []);
  assert.equal(await asleep(), true);
  await daemon.stop();
});

test('waiting --questions lists one line per roadmap with open questions, which nothing else counts', async () => {
  const ws = await workspace([['T-01', 'todo']], { questions: ['Which gateway?', 'Who signs off?'] });
  const ideas = path.join(ws.repo, 'docs', 'ideas', 'ROADMAP.md');
  write(ideas, roadmapText([['B-01', 'todo']], ['Which region first?']));
  await ws.fdeck('reindex');

  // Only questions are left: nothing waits on you.
  assert.deepEqual(await ws.fdeck('waiting', '--json'), { code: 3, out: '', lines: [] });
  assert.deepEqual((await ws.fdeck('waiting')).lines, ['nothing is waiting on you']);
  assert.deepEqual((await ws.fdeck()).lines, ['nothing needs you and nothing is in flight']);

  const questions = async (...argv) => {
    const { code, lines } = await ws.fdeck('waiting', '--questions', '--json', ...argv);
    return { code, listed: lines.map(JSON.parse).sort((a, b) => a.ref.localeCompare(b.ref)) };
  };
  const plan = { type: 'question', ref: 'acme-api/plan', count: 2, title: 'Which gateway?' };
  const other = { type: 'question', ref: 'acme-api/ideas', count: 1, title: 'Which region first?' };
  assert.deepEqual(await questions(), { code: 0, listed: [other, plan] });
  assert.deepEqual((await ws.fdeck('waiting', '--questions')).lines.sort(), [
    'question   acme-api/ideas  1 open: Which region first?', 'question   acme-api/plan  2 open: Which gateway?',
  ]);
  // With something waiting too, they still come apart: neither list has the other's lines.
  ws.session('aaaaaaaa-loose', { state: 'permission', reason: null });
  assert.deepEqual(await ws.waiting(), ['permission aaaaaaaa-loose']);
  assert.deepEqual(await questions(), { code: 0, listed: [other, plan] });

  await ws.fdeck('pin', 'acme-api/ideas');
  assert.deepEqual(await questions('--focus'), { code: 0, listed: [other] });
  await ws.fdeck('snooze', 'acme-api/ideas', '1h');
  assert.deepEqual(await questions(), { code: 0, listed: [plan] });
  await ws.fdeck('snooze', 'acme-api/plan', '1h');
  assert.deepEqual(await questions(), { code: 3, listed: [] });
  assert.deepEqual((await ws.fdeck('waiting', '--questions')).lines, ['no open questions']);
});

test('a session or roadmap snooze covers its sessions, and the focus filter lists only what is pinned', async () => {
  const ws = await workspace();
  ws.session('aaaaaaaa-linked', { cwd: ws.repo, title: 'T-02 Work' });
  ws.session('bbbbbbbb-loose', { state: 'permission', reason: null });
  const everything = ['permission bbbbbbbb-loose', 'asked T-02', 'blocked T-01'];
  assert.deepEqual(await ws.waiting(), everything);
  // The lists show enough of a session id to snooze it by.
  assert.match((await ws.fdeck('waiting')).out, /claude bbbbbbbb: /);

  await ws.fdeck('pin', 'bbbbbbbb');
  await ws.fdeck('pin', 'T-01');
  assert.deepEqual(await ws.waiting('--focus'), ['permission bbbbbbbb-loose', 'blocked T-01']);
  await ws.fdeck('pin', 'T-01', '--remove');
  assert.deepEqual(await ws.waiting('--focus'), ['permission bbbbbbbb-loose']);

  // A change snooze on a session ignores events that leave its state as it was.
  await ws.fdeck('snooze', 'bbbbbbbb', 'change');
  assert.deepEqual(await ws.waiting(), everything.slice(1));
  const since = new Date().toISOString();
  ws.session('bbbbbbbb-loose', { state: 'permission', reason: null, since, lastEvent: since });
  assert.deepEqual(await ws.waiting(), everything);

  // A task snooze takes its session with it; a roadmap snooze takes everything, the bare board's line included.
  await ws.fdeck('snooze', 'T-02', '1h');
  assert.deepEqual(await ws.waiting(), ['permission bbbbbbbb-loose', 'blocked T-01']);
  await ws.fdeck('snooze', 'acme-api/plan', '1h');
  assert.deepEqual(await ws.waiting(), ['permission bbbbbbbb-loose']);
  assert.doesNotMatch((await ws.fdeck()).out, /acme-api\/plan/);
});

// A daemon whose clock the test sets, and which records what it would show.
async function daemonAt(ws) {
  const start = Date.now();
  let clock = start;
  const sent = [];
  const make = () => createDaemon({ env: ws.env, now: () => clock, notify: async (note) => sent.push(note.body) });
  let daemon = make();
  assert.equal((await daemon.open()).ok, true);
  return {
    sent,
    start,
    async at(minutes) {
      clock = start + minutes * MINUTE;
      sent.length = 0;
      await daemon.tick();
      return [...sent];
    },
    async restart() {
      await daemon.stop();
      daemon = make();
      await daemon.open();
    },
    stop: () => daemon.stop(),
  };
}

test('a wait is told once per state change, after its minutes, and never while snoozed', async () => {
  const ws = await workspace([['T-02', 'in progress']]);
  const daemon = await daemonAt(ws);
  const iso = (minutes) => new Date(daemon.start + minutes * MINUTE).toISOString();
  ws.session('worker', { cwd: ws.repo, title: 'T-02 Work', since: iso(0) });
  ws.session('quiet', { reason: 'idle', title: 'Not asking', since: iso(0) });
  ws.session('later', { title: 'Snoozed one', since: iso(0) });
  ws.session('dead', { title: 'Left weeks ago', since: iso(-20 * 24 * 60) });
  addSnooze(await ws.database(), { target: { kind: 'session', tool: 'claude', sessionId: 'later' }, label: 'later', mode: '1h' }, daemon.start);

  assert.deepEqual(await daemon.at(4), []);
  assert.deepEqual(await daemon.at(5), ['Asked you something: T-02 Work']);
  assert.deepEqual(await daemon.at(6), []);
  await daemon.restart();
  assert.deepEqual(await daemon.at(7), []);
  // Awake again after its hour, and still waiting.
  assert.deepEqual(await daemon.at(61), ['Asked you something: Snoozed one']);

  // It worked again and now needs an approval: a new wait, with its own minutes.
  ws.session('worker', { cwd: ws.repo, title: 'T-02 Work', state: 'permission', reason: null, since: iso(70) });
  assert.deepEqual(await daemon.at(74), []);
  assert.deepEqual(await daemon.at(75), ['Needs your approval: T-02 Work']);
  assert.deepEqual(await daemon.at(80), []);
  await daemon.stop();
});

test('the other notify states count from when first seen, and again after the item went away', async () => {
  const ws = await workspace([['T-01', 'blocked']]);
  write(path.join(ws.home, 'config.json'), { roots: [ws.root], notify: { states: ['blocked'], afterMinutes: 5 } });
  // `blocked` needs no gh, but forgetting a gone item does: only a roadmap read in full may forget.
  const gh = stubGh();
  ws.env.PATH = gh.PATH;
  const daemon = await daemonAt(ws);
  assert.deepEqual(await daemon.at(0), []);
  assert.deepEqual(await daemon.at(5), ['A task is blocked: Work T-01']);
  assert.deepEqual(await daemon.at(30), []);

  const rows = async (status) => {
    ws.setRows([['T-01', status]]);
    await ws.fdeck('reindex');
  };
  await rows('in progress');
  assert.deepEqual(await daemon.at(31), []);
  await rows('blocked');
  assert.deepEqual(await daemon.at(32), []);
  assert.deepEqual(await daemon.at(37), ['A task is blocked: Work T-01']);
  await daemon.stop();
});

test('only one daemon runs on a data dir', async () => {
  const ws = await workspace();
  const first = createDaemon({ env: ws.env, notify: async () => {} });
  assert.equal((await first.open()).ok, true);
  const second = createDaemon({ env: ws.env, notify: async () => {}, pid: process.pid + 1 });
  assert.deepEqual(await second.open(), { ok: false, pid: process.pid });
  await first.stop();
  assert.equal(daemonBeat(await ws.database()), null);
});

test('a daemon whose place was taken while the computer slept leaves, and does not write over the other', async () => {
  const ws = await workspace();
  let left = 0;
  const first = createDaemon({ env: ws.env, notify: async () => {}, leave: () => (left += 1) });
  await first.open();
  await first.tick();
  assert.equal(left, 0);
  // Another process that is there.
  writeBeat(await ws.database(), { pid: process.ppid, startedAt: 'x', refreshedAt: null });
  await first.tick();
  await first.tick();
  assert.equal(left, 1);
  assert.equal(daemonBeat(await ws.database()).pid, process.ppid);
  await first.stop();
  assert.equal(daemonBeat(await ws.database()).pid, process.ppid);
});

test('while the daemon beats, a command takes the cache just past its window instead of calling gh', async () => {
  const gh = stubGh();
  const ws = await workspace(undefined, { gh });
  await ws.waiting();
  assert.equal(gh.calls(), 1);
  const db = await ws.database();
  const age = (seconds) => db.prepare("UPDATE cache SET fetched_at = ? WHERE key LIKE 'gh:%'").run(Date.now() - seconds * 1000);
  const beat = (pid, ago = 0) => writeBeat(db, { pid }, Date.now() - ago);

  age(200);
  beat(process.pid);
  await ws.waiting();
  assert.equal(gh.calls(), 1, 'a live daemon is about to refresh it');
  // Far past the window the daemon is not doing its job.
  age(600);
  await ws.waiting();
  assert.equal(gh.calls(), 2);
  age(200);
  beat(process.pid, 5 * MINUTE);
  await ws.waiting();
  assert.equal(gh.calls(), 3, 'a stale heartbeat');
  age(200);
  beat(2 ** 22);
  await ws.waiting();
  assert.equal(gh.calls(), 4, 'a heartbeat of a process that is gone');
});

test('only roadmaps and their task files make the daemon scan', () => {
  const root = path.join(path.sep, 'src');
  const dir = path.join(root, 'acme-api', 'docs', 'plan');
  const index = { dirs: new Set([dir]), files: new Set([path.join(dir, 'T-09.md')]) };
  const excluded = globMatcher(['**/node_modules/**']);
  const changes = (name) => changesIndex(root, name, { excluded, index });
  assert.deepEqual(
    ['acme-web/plan/ROADMAP.md', 'acme-api/docs/plan/tasks/T-10.md', 'acme-api/docs/plan/T-09.md'].filter(changes).length, 3);
  assert.deepEqual(
    ['acme-api/README.md', 'acme-api/docs/plan/notes.md', 'acme-api/node_modules/x/ROADMAP.md', 'acme-api/tasks/T-01.md',
      'acme-api/docs/plan/tasks/T-01.png', null].filter(changes), []);
});

test('a notification target names what a click acts on with the board\'s ids, never a link or the app\'s own id', async () => {
  const gh = stubGh();
  gh.set([pull(2, 'feat/T-02', ['lint']), pull(9, 'release/plan-p1', ['build'])]);
  const ws = await workspace([['T-01', 'blocked'], ['T-02', 'todo']], { gh });
  const roadmapFile = path.join(ws.plan, 'ROADMAP.md');
  fs.writeFileSync(roadmapFile, fs.readFileSync(roadmapFile, 'utf8')
    .replace('## Phases and tasks\n', '## Phases and tasks\n<!-- Release PR: release/plan-p1 → main -->\n'));
  await ws.fdeck('reindex');
  write(path.join(ws.home, 'config.json'), {
    roots: [ws.root], notify: { states: ['asked', 'blocked', 'failing', 'stuck'], afterMinutes: 0 },
  });
  const since = new Date().toISOString();
  ws.session('acme-linked', { cwd: ws.repo, title: 'T-01 Work', since });
  ws.session('acme-loose', { title: 'No task here', since });
  // The linked session has a desktop record: its local_ id must not travel.
  write(path.join(ws.env.FLIGHTDECK_DESKTOP_SESSIONS, 'a', 'local_acme-linked.json'), { cliSessionId: 'acme-linked' });

  const sent = [];
  let clock = Date.now();
  const daemon = createDaemon({ env: ws.env, now: () => clock, notify: async (event) => sent.push(event) });
  assert.equal((await daemon.open()).ok, true);
  await daemon.tick();
  const rid = roadmapId(roadmapFile);
  const of = (body) => sent.find((event) => event.body === body)?.target;
  const none = { open: null, task: null, roadmap: null, snooze: null };
  const session = { ...none, open: 'claude:acme-linked', task: `${rid}.T-01`, snooze: 'claude:acme-linked' };
  assert.deepEqual(of('Asked you something: T-01 Work'), session);
  assert.deepEqual(of('Asked you something: No task here'),
    { ...none, open: 'claude:acme-loose', snooze: 'claude:acme-loose' });
  const task = (key) => ({ ...none, open: `${rid}.${key}`, task: `${rid}.${key}`, snooze: `${rid}.${key}` });
  assert.deepEqual(of('A task is blocked: Work T-01'), task('T-01'));
  assert.deepEqual(of('Failing check: Work T-02'), task('T-02'));
  assert.deepEqual(of('Failing check: PR 9'), { ...none, roadmap: rid });
  assert.equal(new Set(sent.map((event) => event.id)).size, sent.length);

  // Weeks with nothing moving: the roadmap itself is told.
  sent.length = 0;
  ws.setRows([['T-01', 'merged'], ['T-02', 'todo']]);
  await ws.fdeck('reindex');
  gh.set([]);
  await ws.forgetCache();
  fs.rmSync(path.join(ws.home, 'sessions'), { recursive: true });
  clock += 60 * 24 * 60 * MINUTE;
  await daemon.tick();
  assert.deepEqual(sent.map((event) => [event.body.split(':')[0], event.target]), [['Roadmap is stuck', { ...none, roadmap: rid }]]);
  await daemon.stop();
});

test('a notification target and its id carry no path, address or desktop id', async () => {
  const ws = await workspace([['T-01', 'blocked']]);
  write(path.join(ws.home, 'config.json'), { roots: [ws.root], notify: { states: ['blocked', 'asked'], afterMinutes: 0 } });
  ws.session('acme-linked', { cwd: ws.repo, title: 'T-01 Work' });
  write(path.join(ws.env.FLIGHTDECK_DESKTOP_SESSIONS, 'a', 'local_acme-linked.json'), { cliSessionId: 'acme-linked' });
  const sent = [];
  const daemon = createDaemon({ env: ws.env, notify: async (event) => sent.push(event) });
  assert.equal((await daemon.open()).ok, true);
  await daemon.tick();
  assert.equal(sent.length, 2);
  for (const event of sent) {
    assert.deepEqual(Object.keys(event).sort(), ['body', 'id', 'sound', 'subtitle', 'target', 'title']);
    assert.match(event.id, /^[0-9a-f]{16}$/);
    const text = JSON.stringify(event);
    assert.ok(!/local_|:\/\//.test(text) && !text.includes(ws.base), text);
  }
  await daemon.stop();
});

test('the LaunchAgent carries the install shell PATH and data dir, whatever characters they hold',
  { skip: process.platform !== 'darwin' }, () => {
    const dir = tempDir();
    const env = { PATH: '/opt/a & b/<bin>:/usr/bin', FLIGHTDECK_HOME: path.join(dir, 'R&D'), HOME_SECRET: 'x', GH_TOKEN: 'y' };
    const file = path.join(dir, 'agent.plist');
    write(file, plistText({ env, node: '/usr/local/bin/node', script: '/opt/a & b/bin/deck.mjs' }));
    const plist = JSON.parse(execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', file]).toString());
    assert.deepEqual(plist.ProgramArguments.slice(-2), ['/opt/a & b/bin/deck.mjs', 'daemon']);
    assert.equal(plist.ProgramArguments[0], '/usr/local/bin/node');
    // Nothing else of the environment is written to disk.
    assert.deepEqual(plist.EnvironmentVariables, { PATH: env.PATH, FLIGHTDECK_HOME: env.FLIGHTDECK_HOME });
    assert.deepEqual(plist.KeepAlive, { SuccessfulExit: false });
  });

test('install loads the agent and waits for it to run; uninstall stops it before removing the plist', async () => {
  const env = { FLIGHTDECK_HOME: tempDir(), FLIGHTDECK_LAUNCH_AGENTS: tempDir(), PATH: '/usr/bin' };
  const calls = [];
  let loaded = false;
  let prints = 0;
  // launchd as it behaves: `bootout` takes a moment, and the process shows up a moment after `bootstrap`.
  let leaving = 0;
  const runner = async ([verb]) => {
    calls.push(verb);
    if (verb === 'bootstrap') loaded = true;
    if (verb === 'bootout' && loaded) leaving = 2;
    if (verb !== 'print') return { code: 0, stdout: '', stderr: '' };
    if (leaving && --leaving === 0) loaded = false;
    if (!loaded) return { code: 113, stdout: '', stderr: `Could not find service ${LABEL}` };
    prints += 1;
    const running = prints > 1;
    return { code: 0, stderr: '', stdout: `x = {\n\tstate = ${running ? 'running\n\tpid = 4242' : 'spawn scheduled'}\n\t\tstate = active\n}\n` };
  };
  const options = { runner, uid: 501, pause: 1 };
  assert.partialDeepStrictEqual(await installAgent(env, options), { installed: true, running: true, pid: 4242 });
  assert.ok(fs.existsSync(plistPath(env)));

  calls.length = 0;
  assert.equal(await uninstallAgent(env, options), true);
  assert.ok(calls.includes('bootout'));
  assert.equal(loaded, false);
  assert.ok(!fs.existsSync(plistPath(env)));
  assert.partialDeepStrictEqual(await agentStatus(env, options), { installed: false, running: false });
  assert.equal(await uninstallAgent(env, options), false);
});

const readLog = (ws) => {
  try {
    return fs.readFileSync(path.join(ws.home, 'flightdeck.log'), 'utf8');
  } catch {
    return '';
  }
};

test('a config.json that does not parse stops the daemon before it claims anything, and says why without its contents', async () => {
  const ws = await workspace();
  write(path.join(ws.home, 'config.json'), `{"roots": ["${ws.root}"], "secret-note": "hunter2",}`);
  const daemon = createDaemon({ env: ws.env, notify: async () => {} });
  const claim = await daemon.open();
  assert.equal(claim.ok, false);
  assert.equal(claim.invalid, true);
  assert.equal(daemonBeat(await ws.database()), null);
  assert.match(readLog(ws), /daemon: config\.json invalid: /);
  assert.doesNotMatch(readLog(ws), /hunter2/);
});

test('a daemon whose run throws exits non-zero with no heartbeat, so launchd restarts it', async () => {
  const ws = await workspace();
  // A file where the sessions folder belongs makes run fail after it has begun.
  write(path.join(ws.home, 'sessions'), '');
  const codes = [];
  await runDaemon({ env: ws.env, print: () => {}, exit: (code) => codes.push(code), launchApp: null });
  assert.deepEqual(codes, [1]);
  assert.equal(daemonBeat(await ws.database()), null);
  assert.match(readLog(ws), /daemon: .*failed/);
  assert.equal(process.listenerCount('SIGTERM'), 0);
});

test('a config.json that breaks while the daemon runs keeps the last good one and logs once', async () => {
  const ws = await workspace([['T-02', 'in progress']]);
  const daemon = await daemonAt(ws);
  ws.session('worker', { cwd: ws.repo, title: 'T-02 Work', since: new Date(daemon.start).toISOString() });
  write(path.join(ws.home, 'config.json'), '{"roots": [');
  assert.deepEqual(await daemon.at(4), []);
  assert.deepEqual(await daemon.at(5), ['Asked you something: T-02 Work']);
  await daemon.at(6);
  assert.equal(readLog(ws).match(/config\.json invalid/g)?.length, 1);
  await daemon.stop();
});

test('a notify.afterMinutes that is not a positive-or-zero number falls back to five minutes', async () => {
  for (const bad of ['x', -3, null]) {
    const ws = await workspace([['T-02', 'in progress']]);
    write(path.join(ws.home, 'config.json'), { roots: [ws.root], notify: { afterMinutes: bad } });
    const daemon = await daemonAt(ws);
    ws.session('worker', { cwd: ws.repo, title: 'T-02 Work', since: new Date(daemon.start).toISOString() });
    assert.deepEqual(await daemon.at(0), [], `afterMinutes ${bad}`);
    assert.deepEqual(await daemon.at(5), ['Asked you something: T-02 Work']);
    await daemon.stop();
  }
});

test('a notify.states that is not a list falls back to the default states', async () => {
  const ws = await workspace([['T-02', 'in progress']]);
  write(path.join(ws.home, 'config.json'), { roots: [ws.root], notify: { states: 'asked' } });
  const daemon = await daemonAt(ws);
  ws.session('worker', { cwd: ws.repo, title: 'T-02 Work', since: new Date(daemon.start).toISOString() });
  assert.deepEqual(await daemon.at(5), ['Asked you something: T-02 Work']);
  await daemon.stop();
});

// An event stream as the app's menu bar holds it: `next()` resolves on the next `board` event.
async function boardEvents(url) {
  const abort = new AbortController();
  const response = await fetch(new URL('api/events', url), { signal: abort.signal });
  const reader = response.body.getReader();
  let waiting = null;
  (async () => {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return;
      if (Buffer.from(value).toString().includes('event: board')) waiting?.();
    }
  })().catch(() => {});
  return { next: () => new Promise((resolve) => (waiting = resolve)), close: () => abort.abort() };
}

test('the app\'s count follows the CLI within 5 s of a change that no session file announces, while gh hangs', { timeout: 60_000 }, async () => {
  const gh = stubGh();
  const ws = await workspace([['T-01', 'blocked'], ['T-02', 'todo']], { gh });
  // Something cached, as on any install that has run before.
  await ws.waiting();
  fs.mkdirSync(ws.env.FLIGHTDECK_DESKTOP_SESSIONS, { recursive: true });
  const transcript = path.join(ws.base, 'transcript.jsonl');
  const since = new Date(Date.now() - 60_000).toISOString();
  ws.session('approval', { state: 'permission', reason: null, pending: true, since, transcriptPath: transcript });
  ws.session('question', { since });
  let launches = 0;
  const daemon = createDaemon({
    env: ws.env, notify: async () => {},
    // The app reads server.json first thing, so it is launched once that is written.
    launchApp: async () => {
      assert.ok(fs.existsSync(path.join(ws.home, 'server.json')));
      launches += 1;
      return { app: '/acme/Flightdeck.app', code: 0 };
    },
  });
  assert.equal((await daemon.open()).ok, true);
  daemon.run();
  const server = await daemon.serve({ isOwnPeer: async () => true });
  const stream = await boardEvents(server.url);
  const count = async () => (await (await fetch(new URL('api/board', server.url))).json()).needsYou.length;
  try {
    assert.equal(await count(), 3);
    // Reads the board each time the stream says it moved, as the menu bar does, until it counts what is expected.
    const follows = async (what, expected, change) => {
      let told = stream.next();
      const started = Date.now();
      await change();
      for (;;) {
        let timer;
        const late = new Promise((_, reject) => (timer = setTimeout(
          () => reject(new Error(`${what}: no board with ${expected} told within 5 s`)), started + 5000 - Date.now())));
        await Promise.race([told, late]).finally(() => clearTimeout(timer));
        told = stream.next();
        if ((await count()) === expected) break;
      }
      assert.equal((await ws.waiting()).length, expected, `${what}: fdeck waiting`);
      // The command above writes to the index: let the daemon see that now, so it cannot stand in for the next change.
      await sleep(1500);
    };
    // The same for the commands that set the test up.
    await sleep(1500);
    await follows('CLI snooze', 2, () => ws.fdeck('snooze', 'T-01', '1h'));
    await follows('snooze reaching its time', 3, async () => {
      const db = await ws.database();
      // Past the look that sees this write, so that only the time passing can tell.
      db.prepare('UPDATE snoozes SET until = ?').run(Date.now() + 2500);
      db.close();
    });
    await follows('approval seen only in the transcript', 2, () => fs.writeFileSync(transcript, 'x'));
    await follows('session archived in the desktop app', 1, () => write(
      path.join(ws.env.FLIGHTDECK_DESKTOP_SESSIONS, 'a', 'local_0a.json'),
      { cliSessionId: 'question', title: 'Question', isArchived: true },
    ));
    // Last, with a tick stuck on gh for what the cache no longer covers: the scan must not wait behind it.
    fs.writeFileSync(path.join(gh.PATH, 'gh'), '#!/bin/sh\nexec /bin/sleep 8\n');
    (await ws.database()).exec("UPDATE cache SET fetched_at = 1 WHERE key NOT LIKE 'daemon:%'");
    daemon.tick();
    await sleep(1500);
    await follows('roadmap edit while gh hangs', 2, () => ws.setRows([['T-01', 'blocked'], ['T-02', 'blocked']]));
  } finally {
    stream.close();
    await daemon.stop();
  }
  assert.equal(launches, 1);
});

test('a desktop record write counts as a change only when a session of the app is indexed to show it', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fd-record-'));
  after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const db = await openIndex(dir);
  const file = path.join(dir, 'local_1.json');
  fs.writeFileSync(file, JSON.stringify({ cliSessionId: 's1', title: 'a title' }));
  assert.equal(recordChanged(db, file), false, 'with no session row, no page shows the record');
  db.prepare(`INSERT INTO sessions (tool, session_id, state, pending, asked_flag) VALUES ('claude', 's1', 'waiting', 0, 0)`).run();
  assert.equal(recordChanged(db, file), true, 'a new record of an indexed session is news');
  db.close();
});

test('an app server that fails to start leaves the daemon running without the app, and says so in one line', async () => {
  const ws = await workspace();
  // A directory where server.json belongs makes serve fail after it has begun listening.
  fs.mkdirSync(path.join(ws.home, 'server.json'), { recursive: true });
  const codes = [];
  const done = runDaemon({ env: ws.env, print: () => {}, exit: (code) => codes.push(code), launchApp: null });
  const deadline = Date.now() + 10000;
  while (!/app server failed to start/.test(readLog(ws)) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
  assert.match(readLog(ws), /daemon: app server failed to start \(\w+\)\n/);
  assert.doesNotMatch(readLog(ws), /daemon: failed to start/);
  assert.deepEqual(codes, []);
  assert.notEqual(daemonBeat(await ws.database()), null);
  process.emit('SIGTERM');
  await done;
  assert.deepEqual(codes, [0]);
});

test('a glob with many ** segments matches what one would, without backtracking', () => {
  const path30 = Array.from({ length: 30 }, (_, i) => `d${i}`).join('/');
  const started = Date.now();
  assert.equal(globMatcher(['**/'.repeat(15) + 'x'])(`${path30}/y`), false);
  assert.ok(Date.now() - started < 100);
  const many = globMatcher(['**/'.repeat(15) + 'x']);
  const one = globMatcher(['**/x']);
  for (const value of ['x', 'a/x', 'a/b/c/x', '.hidden/x', 'a/xx', 'ax', 'a/x/b']) assert.equal(many(value), one(value), value);
});

test('a notification does not wait for the project pull request calls', async () => {
  const gh = tempDir();
  const done = path.join(gh, 'done');
  write(path.join(gh, 'gh'),
    `#!/bin/sh\ncase "$*" in *'--state open'*|'search prs'*) /bin/sleep 1; : > '${done}' ;; esac\necho '[]'\n`);
  fs.chmodSync(path.join(gh, 'gh'), 0o755);
  const ws = await workspace([['T-01', 'blocked']], { gh: { PATH: gh } });
  write(path.join(ws.home, 'config.json'), {
    roots: [ws.root], projects: { acme: ['acme-*'] }, notify: { states: ['blocked'], afterMinutes: 0 },
  });
  const slowWhenSent = [];
  const daemon = createDaemon({ env: ws.env, notify: async () => slowWhenSent.push(fs.existsSync(done)) });
  assert.equal((await daemon.open()).ok, true);
  await daemon.scan();
  await daemon.tick();
  await daemon.stop();
  assert.ok(fs.existsSync(done), 'the project calls ran');
  assert.deepEqual(slowWhenSent, [false]);
});
