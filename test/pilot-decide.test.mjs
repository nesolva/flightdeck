import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  AUTO_REASONS, API_BACK_TEXT, CI_RED_TEXT, NO_PR_TEXT, QUIET_REASONS, USER_REASONS, decide, outageOffset,
} from '../src/pilot/decide.mjs';

const MINUTE = 60 * 1000;
const NOW = Date.parse('2026-12-15T10:00:00.000Z');
const ago = (minutes) => new Date(NOW - minutes * MINUTE).toISOString();
const ahead = (minutes) => new Date(NOW + minutes * MINUTE).toISOString();

const PATH = '/work/acme-api/docs/features/shop/ROADMAP.md';
const green = { passed: 3, pending: 0, failing: [] };
const pull = (over = {}) => ({ number: 7, state: 'OPEN', baseRefName: 'release/shop', checks: green, ...over });
const task = (n, over = {}) => ({
  tid: `T-0${n}`, ord: n, status: 'todo', depends: 'none', prs: [], pulls: [], prKnown: true,
  detail: { gate: 'none', baseBranch: 'release/shop' }, ...over,
});
const roadmapOf = (tasks, over = {}) => ({
  path: PATH, slug: 'shop', identity: 'acme-api-id', plan: 'local', ghKnown: true, tasks, sessions: [], releases: [],
  releasePulls: [], repoSlug: 'acme/api', defaultBranch: 'main', pilot: { on: true }, state: 'active', ...over,
});
const run = (over = {}) => ({
  id: 'r1', path: PATH, identity: 'acme-api-id', kind: 'step', step: 'dispatch', task: null, state: 'running', attempt: 1,
  bg_id: 'aaaaaaa1', session_id: 'sess-1', started_at: ago(30), ended_at: null, reason: null, version: 1, ...over,
});
const worker = (n, over = {}) => run({ id: `w${n}`, kind: 'worker', step: null, task: `T-0${n}`, bg_id: `bbbbbbb${n}`, session_id: `sess-w${n}`, ...over });
const agent = (r, turn = 'busy', over = {}) => ({ id: r.bg_id, sessionId: r.session_id, turn, apiDown: false, ...over });
const config = (over = {}) => ({ pilot: { enabled: true, maxSessions: 4, maxPerRepo: 3, merge: { acme: 'after-review' }, ...over } });

const never = config({ merge: {} });
const go = (input) => decide({ runs: [], sessions: [], agents: [], limits: {}, config: config(), now: NOW, ...input });
const only = (decision, fields) => Object.fromEntries(Object.keys(fields).map((key) => [key, decision[key]]));

// ---- the closed lists: one case per reason ----

const base = () => roadmapOf([task(1), task(2)]);
const asks = (turn, over = {}) => {
  const w = worker(1, over);
  return { roadmap: roadmapOf([task(1, { status: 'in progress' }), task(2, { depends: 'T-01' })]), runs: [w], agents: [agent(w, turn)] };
};
const releaseReady = (over = {}) => roadmapOf([task(1, { status: 'integrated' }), task(2, { status: 'integrated' })], over);
const failedStart = (reason) => ({ roadmap: base(), runs: [run({ state: 'failed', reason, ended_at: ago(5) })] });

const CASES = {
  question: () => asks('question'),
  asleep: () => asks('busy', { state: 'asleep' }),
  permission: () => asks('permission'),
  gate: () => ({ roadmap: roadmapOf([task(1, { status: 'in progress', detail: { gate: 'check the staging data' } })]) }),
  row: () => ({ roadmap: roadmapOf([task(1, { status: 'needs you' })]) }),
  'ci-red': () => {
    const w = worker(1, { attempt: 2, state: 'ended' });
    return { roadmap: roadmapOf([task(1, { status: 'in progress', pulls: [pull({ checks: { ...green, failing: ['verify'] } })] })]), runs: [w] };
  },
  'failed-twice': () => ({ roadmap: roadmapOf([task(1, { status: 'in progress' })]), runs: [worker(1, { attempt: 2, state: 'ended' })] }),
  'not-trusted': () => failedStart('not-trusted'),
  'no-claude': () => failedStart('no-claude'),
  'merge-yours': () => ({
    roadmap: releaseReady({ releasePulls: [pull({ number: 9, baseRefName: 'main' })] }),
    runs: [run({ step: 'release', state: 'ended', ended_at: ago(10) })],
    config: never,
  }),
  'merge-unexpected': () => ({
    roadmap: releaseReady({ releasePulls: [pull({ state: 'MERGED', baseRefName: 'main', mergedAt: ago(2) })] }),
    runs: [run({ step: 'release', state: 'running', started_at: ago(30) })],
    config: never,
  }),
  handed: () => asks('busy', { state: 'handed' }),
  'plan-not-local': () => ({ roadmap: roadmapOf([task(1)], { plan: 'tracked' }) }),
  usage: () => ({ roadmap: base(), limits: { usage: { stop: true, status: 'over', until: ahead(90) } } }),
  machine: () => ({ roadmap: base(), limits: { machine: { stop: true, why: 'machine', reasons: ['memory'] } } }),
  slots: () => ({ roadmap: base(), runs: [worker(3), worker(4), worker(5)].map((w, i) => ({ ...w, path: `/work/acme-web/${i}`, identity: 'acme-web-id' })).concat(worker(6, { path: '/work/other', identity: 'x' })) }),
  'release-busy': () => ({
    roadmap: releaseReady(),
    runs: [run({ id: 'other', path: '/work/globex/ROADMAP.md', identity: 'globex-id', step: 'release', bg_id: 'cccccccc', session_id: 'sess-other' })],
  }),
  'api-down': () => {
    const w = worker(1);
    return { roadmap: roadmapOf([task(1, { status: 'in progress' })]), runs: [w], agents: [agent(w, 'ended', { apiDown: true })], outages: { w1: { since: ago(0.5), tries: 0 } } };
  },
  'pulls-unknown': () => ({ roadmap: roadmapOf([task(1, { status: 'in progress', prs: [{ label: '#7' }] })], { ghKnown: false }) }),
  'ship-running': () => ({
    roadmap: base(),
    sessions: [{ title: 'Dispatch shop p1: T-01', state: 'working', identity: 'acme-api-id', sessionId: 'app-1' }],
  }),
  off: () => ({ roadmap: { ...base(), pilot: { on: false } } }),
  idle: () => ({ roadmap: roadmapOf([task(1, { status: 'in progress' })]) }),
};

test('pilot decide why: every reason of the closed lists has a case, and no case is for a reason outside them', () => {
  const listed = [...USER_REASONS, ...AUTO_REASONS, ...QUIET_REASONS];
  assert.deepEqual(Object.keys(CASES).sort(), [...listed].sort());
  for (const [why, build] of Object.entries(CASES)) {
    const decision = go(build());
    assert.equal(decision.why, why, `${why}: got ${JSON.stringify(decision)}`);
    assert.equal(decision.do, why === 'merge-unexpected' ? 'stop' : 'wait', why);
  }
});

test('pilot decide why: the user is not the one to answer for reasons that lift by themselves', () => {
  for (const why of AUTO_REASONS) assert.ok(!USER_REASONS.includes(why), why);
  const decision = go(CASES.usage());
  assert.equal(decision.until, ahead(90));
});

test('pilot decide why: the global switch and the roadmap switch must both be on, and off says nothing else', () => {
  assert.equal(go({ roadmap: base(), config: config({ enabled: false }) }).why, 'off');
  assert.deepEqual(only(go({ roadmap: base() }), { do: 1, step: 1, tasks: 1 }), { do: 'start', step: 'dispatch', tasks: ['T-01', 'T-02'] });
});

test('pilot decide why: a user reason comes before one that lifts by itself', () => {
  const input = CASES.row();
  assert.equal(go({ ...input, limits: { usage: { stop: true, status: 'over', until: ahead(5) } } }).why, 'row');
});

// ---- integrate (A12) ----

test('pilot decide integrate: a pull request with checks still running is not integrated', () => {
  const pending = pull({ checks: { passed: 1, pending: 2, failing: [] } });
  const decision = go({ roadmap: roadmapOf([task(1, { status: 'in progress', pulls: [pending] })]) });
  assert.notEqual(decision.step, 'integrate');
  assert.equal(decision.do, 'wait');
});

test('pilot decide integrate: one green pull request integrates now and alone, with two other workers alive', () => {
  const workers = [worker(1, { state: 'ended' }), worker(2), worker(3)];
  const roadmap = roadmapOf([
    task(1, { status: 'in progress', pulls: [pull()] }),
    task(2, { status: 'in progress' }),
    task(3, { status: 'in progress', pulls: [pull({ number: 8, checks: { passed: 0, pending: 1, failing: [] } })] }),
  ]);
  const decision = go({ roadmap, runs: workers, agents: workers.slice(1).map((w) => agent(w)) });
  assert.deepEqual(only(decision, { do: 1, step: 1, tasks: 1 }), { do: 'start', step: 'integrate', tasks: ['T-01'] });
});

test('pilot decide integrate: a pull request with no checks in the repo counts as green', () => {
  const none = pull({ checks: { passed: 0, pending: 0, failing: [] } });
  const decision = go({ roadmap: roadmapOf([task(1, { status: 'in progress', pulls: [none] })]) });
  assert.deepEqual(only(decision, { step: 1, tasks: 1 }), { step: 'integrate', tasks: ['T-01'] });
});

test('pilot decide integrate: one that turns green while the step runs waits for that step, not for the workers', () => {
  const step = run({ step: 'integrate', task: 'T-01' });
  const w = worker(2);
  const roadmap = roadmapOf([
    task(1, { status: 'integrated' }),
    task(2, { status: 'in progress', pulls: [pull({ number: 8 })] }),
    task(3, { status: 'in progress' }),
  ]);
  const running = go({ roadmap, runs: [step, w, worker(3)], agents: [agent(step), agent(w)] });
  assert.equal(running.why, 'ship-running');
  // The step ends: the same lap starts the next one, with the workers still alive.
  const ended = go({ roadmap, runs: [{ ...step, state: 'ended', ended_at: ago(0) }, w, worker(3)], agents: [agent(w)] });
  assert.deepEqual(only(ended, { do: 1, step: 1, tasks: 1, attempt: 1 }), { do: 'start', step: 'integrate', tasks: ['T-02'], attempt: 1 });
});

test('pilot decide integrate: with one free slot, integrate goes before a task that is waiting to start', () => {
  const live = [worker(5), worker(6), worker(7)].map((w, i) => ({ ...w, path: `/work/globex/${i}`, identity: 'globex-id' }));
  const roadmap = roadmapOf([task(1, { status: 'in progress', pulls: [pull()] }), task(2)]);
  const decision = go({ roadmap, runs: live });
  assert.deepEqual(only(decision, { do: 1, step: 1, tasks: 1 }), { do: 'start', step: 'integrate', tasks: ['T-01'] });
  const none = go({ roadmap, runs: [...live, worker(8, { path: '/work/globex/9', identity: 'globex-id' })] });
  assert.equal(none.why, 'slots');
});

// ---- attempts (A13, A14) ----

test('pilot decide attempts: a step that ended without changing anything is tried once more, then it stops', () => {
  const roadmap = roadmapOf([task(1)]);
  const first = run({ step: 'dispatch', task: 'T-01', state: 'ended', attempt: 1, ended_at: ago(3) });
  const retry = go({ roadmap, runs: [first] });
  assert.deepEqual(only(retry, { do: 1, step: 1, attempt: 1 }), { do: 'start', step: 'dispatch', attempt: 2 });
  const second = go({ roadmap, runs: [{ ...first, attempt: 2 }] });
  assert.deepEqual(only(second, { do: 1, why: 1 }), { do: 'wait', why: 'failed-twice' });
  // Other rows, other step: a fresh start.
  const moved = go({ roadmap: roadmapOf([task(1, { status: 'integrated' }), task(2)]), runs: [{ ...first, attempt: 2 }] });
  assert.deepEqual(only(moved, { do: 1, tasks: 1, attempt: 1 }), { do: 'start', tasks: ['T-02'], attempt: 1 });
});

test('pilot decide attempts: a worker that ends without a pull request is resumed once with a fixed text, then failed-twice', () => {
  const roadmap = roadmapOf([task(1, { status: 'in progress' })]);
  const w = worker(1, { state: 'ended', attempt: 1 });
  const resumed = go({ roadmap, runs: [w] });
  assert.deepEqual(only(resumed, { do: 1, text: 1, attempt: 1 }), { do: 'resume', text: NO_PR_TEXT, attempt: 2 });
  assert.equal(resumed.run.id, 'w1');
  assert.equal(go({ roadmap, runs: [{ ...w, attempt: 2 }] }).why, 'failed-twice');
});

test('pilot decide attempts: a pull request with red checks gets one resume of its worker, then ci-red', () => {
  const red = pull({ checks: { passed: 1, pending: 0, failing: ['verify'] } });
  const roadmap = roadmapOf([task(1, { status: 'in progress', pulls: [red] })]);
  const w = worker(1);
  const resumed = go({ roadmap, runs: [w], agents: [agent(w, 'ended')] });
  assert.deepEqual(only(resumed, { do: 1, text: 1, attempt: 1 }), { do: 'resume', text: CI_RED_TEXT, attempt: 2 });
  assert.equal(go({ roadmap, runs: [{ ...w, attempt: 2 }], agents: [agent(w, 'ended')] }).why, 'ci-red');
});

test('pilot decide attempts: a worker that ended without a pull request is handled in that lap, not after the others', () => {
  const roadmap = roadmapOf([task(1, { status: 'in progress' }), task(2, { status: 'in progress' })]);
  const ended = worker(1, { state: 'ended' });
  const busy = worker(2);
  const decision = go({ roadmap, runs: [ended, busy], agents: [agent(busy)] });
  assert.equal(decision.do, 'resume');
  assert.equal(decision.run.id, 'w1');
});

test('pilot decide attempts: an API outage is not an attempt, however many times, and never goes to the user', () => {
  const roadmap = roadmapOf([task(1, { status: 'in progress' })]);
  const w = worker(1, { attempt: 2 });
  const down = [agent(w, 'ended', { apiDown: true })];
  const decision = go({ roadmap, runs: [w], agents: down, outages: { w1: { since: ago(40), tries: 3 } } });
  assert.deepEqual(only(decision, { do: 1, text: 1 }), { do: 'resume', text: API_BACK_TEXT });
  assert.equal(decision.attempt, undefined);
  // Not due yet: it waits and says until when. 1, 5, 15, 30 minutes, then every 30.
  const early = go({ roadmap, runs: [w], agents: down, outages: { w1: { since: ago(2), tries: 1 } } });
  assert.deepEqual(only(early, { do: 1, why: 1, until: 1 }), { do: 'wait', why: 'api-down', until: ahead(3) });
  assert.deepEqual([0, 1, 2, 3, 4, 5].map((tries) => outageOffset(tries) / MINUTE), [1, 5, 15, 30, 60, 90]);
});

test('pilot decide attempts: with four sessions down it resumes one, and the others when that one works', () => {
  const ws = [1, 2, 3, 4].map((n) => worker(n, { started_at: ago(60 - n) }));
  const roadmap = roadmapOf([1, 2, 3, 4].map((n) => task(n, { status: 'in progress' })));
  const outages = Object.fromEntries(ws.map((w) => [w.id, { since: ago(10), tries: 0 }]));
  const allDown = ws.map((w) => agent(w, 'ended', { apiDown: true }));
  const first = go({ roadmap, runs: ws, agents: allDown, outages });
  assert.equal(first.run.id, 'w1');
  // That one is being resumed: the rest wait.
  const during = go({ roadmap, runs: ws.map((w) => (w.id === 'w1' ? { ...w, state: 'resuming' } : w)), agents: allDown.slice(1), outages });
  assert.equal(during.why, 'api-down');
  // It works: the next one.
  const working = go({ roadmap, runs: ws, agents: [agent(ws[0]), ...allDown.slice(1)], outages });
  assert.equal(working.run.id, 'w2');
  // None of these is ever a reason for the user.
  for (const decision of [first, during, working]) assert.ok(!USER_REASONS.includes(decision.why), decision.why);
});

// ---- release (A15, A18) ----

test('pilot decide release: with "never", release ends in merge-yours and never asks for the merge; a merge brings it back once more', () => {
  const rows = [task(1, { status: 'integrated' })];
  const first = go({ roadmap: roadmapOf(rows), config: config({ merge: {} }) });
  assert.deepEqual(only(first, { do: 1, step: 1, merge: 1 }), { do: 'start', step: 'release', merge: 'never' });
  const finished = run({ step: 'release', state: 'ended', attempt: 1, ended_at: ago(20) });
  const open = pull({ number: 9, baseRefName: 'main' });
  const waiting = go({ roadmap: roadmapOf(rows, { releasePulls: [open] }), runs: [finished], config: config({ merge: {} }) });
  assert.deepEqual(only(waiting, { do: 1, why: 1, pr: 1 }), { do: 'wait', why: 'merge-yours', pr: 9 });
  // The user merged it, after the release had ended: rows are still integrated, so release runs again, as a new first attempt.
  const merged = go({
    roadmap: roadmapOf(rows, { releasePulls: [{ ...open, state: 'MERGED', mergedAt: ago(5) }] }),
    runs: [{ ...finished, attempt: 2 }], config: config({ merge: {} }),
  });
  assert.deepEqual(only(merged, { do: 1, step: 1, attempt: 1 }), { do: 'start', step: 'release', attempt: 1 });
});

test('pilot decide release: with "after-review" release is a step like the others, and a merge made by someone else is not unexpected', () => {
  const rows = [task(1, { status: 'integrated' })];
  const start = go({ roadmap: roadmapOf(rows) });
  assert.deepEqual(only(start, { do: 1, step: 1, merge: 1 }), { do: 'start', step: 'release', merge: 'after-review' });
  // "never", the user merged after the run ended: not the autopilot's doing.
  const done = run({ step: 'release', state: 'ended', ended_at: ago(20) });
  const merged = pull({ state: 'MERGED', baseRefName: 'main', mergedAt: ago(5) });
  const calm = go({ roadmap: roadmapOf(rows, { releasePulls: [merged] }), runs: [done], config: config({ merge: {} }) });
  assert.equal(calm.do, 'start');
});

test('pilot decide release: a merge during a release run in a repo that never merges stops everything', () => {
  const stop = go(CASES['merge-unexpected']());
  assert.deepEqual(only(stop, { do: 1, why: 1, run: 1 }), { do: 'stop', why: 'merge-unexpected', run: 'r1' });
  // The same pull request in a repo that merges after review is the plan.
  const planned = go({ ...CASES['merge-unexpected'](), config: config() });
  assert.notEqual(planned.why, 'merge-unexpected');
});

// ---- ship-running ----

test('pilot decide ship-running: the autopilot\'s own finished session is not a ship step running, the app\'s one is', () => {
  const step = run({ step: 'dispatch', state: 'ended', task: 'T-01', session_id: 'sess-own', ended_at: ago(1) });
  const title = 'Dispatch shop p1: T-01';
  const own = { title, state: 'waiting', identity: 'acme-api-id', sessionId: 'sess-own' };
  const mine = go({ roadmap: roadmapOf([task(1)]), runs: [step], sessions: [own] });
  assert.equal(mine.do, 'start');
  const app = go({ roadmap: roadmapOf([task(1)]), runs: [step], sessions: [{ ...own, sessionId: 'sess-app' }] });
  assert.equal(app.why, 'ship-running');
  // Another step of the same roadmap, started by hand, holds the autopilot's too.
  const other = go({ roadmap: roadmapOf([task(1, { status: 'integrated' }), task(2, { status: 'in progress', pulls: [pull()] })]), sessions: [{ ...own, title: 'Release shop p1: T-01', sessionId: 'sess-app' }] });
  assert.equal(other.why, 'ship-running');
});

// ---- independent tasks ----

test('pilot decide independent: a task that waits on the user does not hold the ones that do not depend on it', () => {
  const roadmap = roadmapOf([task(1, { status: 'needs you' }), task(2, { depends: 'T-01' }), task(3)]);
  const decision = go({ roadmap });
  assert.deepEqual(only(decision, { do: 1, step: 1, tasks: 1 }), { do: 'start', step: 'dispatch', tasks: ['T-03'] });
  // Only dependents are held: with nothing independent, the reason is the held task's.
  const alone = go({ roadmap: roadmapOf([task(1, { status: 'needs you' }), task(2, { depends: 'T-01' })]) });
  assert.deepEqual(only(alone, { do: 1, why: 1, task: 1 }), { do: 'wait', why: 'row', task: 'T-01' });
  // A worker asking holds its task only.
  const w = worker(1);
  const asking = go({ roadmap: roadmapOf([task(1, { status: 'in progress' }), task(2, { status: 'in progress', pulls: [pull({ number: 8 })] })]), runs: [w], agents: [agent(w, 'question')] });
  assert.deepEqual(only(asking, { do: 1, step: 1, tasks: 1 }), { do: 'start', step: 'integrate', tasks: ['T-02'] });
});

// ---- unknown ----

test('pilot decide unknown: pull requests not read, or `claude` not answering, wait and never start', () => {
  const unread = go({ roadmap: roadmapOf([task(1, { status: 'in progress', prs: [{ label: '#7' }] }), task(2)], { ghKnown: false }) });
  assert.equal(unread.do, 'wait');
  assert.equal(unread.why, 'pulls-unknown');
  // Rows alone would dispatch, but gh did not answer for the repo: nothing starts.
  assert.equal(go({ roadmap: roadmapOf([task(1)], { ghKnown: false }) }).why, 'pulls-unknown');
  const silent = go({ roadmap: base(), agents: null });
  assert.deepEqual(only(silent, { do: 1, why: 1 }), { do: 'wait', why: 'api-down' });
  // The same worker, gh unknown: no resume for "no pull request" either.
  const w = worker(1, { state: 'ended' });
  const hidden = go({ roadmap: roadmapOf([task(1, { status: 'in progress' })], { ghKnown: false }), runs: [w] });
  assert.equal(hidden.do, 'wait');
});
