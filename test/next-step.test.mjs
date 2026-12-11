// The next `gutix:ship` step of a roadmap: the rules in their order, and the reasons for none.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { needsYou } from '../src/index/needs-you.mjs';
import { nextStep, shipCommand } from '../src/index/next-step.mjs';

const PATH = '/acme/acme-api/docs/features/checkout/ROADMAP.md';

// Rows as the index gives them: [status, extra].
function roadmap(rows, extra = {}) {
  const tasks = rows.map(([status, more], ord) =>
    ({ ord, tid: `T-0${ord + 1}`, title: `Work ${ord + 1}`, status, prs: [], pulls: [], depends: '', detail: null, ...more }));
  const made = {
    path: PATH, slug: 'checkout', identity: 'acme/acme-api', plan: 'local · docs/features/checkout', error: null, replaced: false,
    state: 'in flight', ghKnown: true, tasks, sessions: [], ...extra,
  };
  made.sessions = (extra.sessions ?? []).map((s) => ({ ...s, task: tasks[s.row] }));
  return made;
}
const open = (more = {}) => ({ state: 'OPEN', number: 7, url: 'acme-pull-7', baseRefName: 'release/checkout', checks: { failing: [] }, ...more });
const ship = (title, more = {}) => ({ title, identity: 'acme/acme-api', state: 'working', ...more });
const next = (rows, extra, sessions) => nextStep(roadmap(rows, extra), { sessions });
const step = (rows, extra, sessions) => {
  const found = next(rows, extra, sessions);
  return found && [found.step, found.tasks, found.why];
};

test('next step: an open green pull request wins; else dispatch lists the rows whose dependencies are delivered; else release', () => {
  assert.deepEqual(step([['in progress', { pulls: [open()] }], ['todo']]), ['integrate', ['T-01'], null]);

  assert.deepEqual(step([['integrated'], ['todo', { depends: 'T-01' }], ['todo', { depends: 'T-01, T-02' }], ['ready', { depends: '—' }]]),
    ['dispatch', ['T-02', 'T-04'], null]);
  // A blocked row that only names rows counts; a delivered `merged` too.
  assert.deepEqual(step([['merged'], ['blocked', { depends: 'T-01 (merged)' }]]), ['dispatch', ['T-02'], null]);
  // Dropped, cancelled and done rows deliver nothing (gutix 0.24.2); neither does a free-text term.
  for (const closed of ['dropped', 'cancelled', 'done']) assert.equal(step([[closed], ['todo', { depends: 'T-01' }]]), null, closed);
  assert.equal(step([['integrated'], ['todo', { depends: 'T-01, the user signs off' }]]), null);
  assert.equal(step([['integrated'], ['blocked', { depends: 'the user signs off' }]]), null);
  assert.equal(step([['todo', { depends: 'T-01' }]]), null);

  assert.deepEqual(step([['integrated'], ['merged'], ['deferred'], ['integrated']]), ['release', [], null]);
  // Nothing integrated: nothing to publish. A row still open: not yet.
  assert.equal(step([['merged'], ['deferred']]), null);
  assert.equal(step([['integrated'], ['in progress']]), null);
});

test('next step: no step when the plan is not local, the roadmap is over or its table cannot be read', () => {
  const rows = [['todo']];
  for (const plan of ['in git', 'git · docs/x', null, '']) {
    assert.deepEqual(step(rows, { plan }), [null, [], 'plan-not-local'], String(plan));
  }
  assert.equal(step(rows, { state: 'done' }), null);
  assert.equal(step(rows, { replaced: true }), null);
  assert.equal(step(rows, { error: 'no table' }), null);
  assert.equal(step([]), null);
});

test('next step: gh not answering with a row in progress is unknown, never a guess, and keeps dispatch back', () => {
  const todo = ['todo'];
  assert.deepEqual(step([['in progress'], todo], { ghKnown: false }), [null, [], 'pulls-unknown']);
  assert.deepEqual(step([['todo', { prs: [{ number: 3 }] }], todo], { ghKnown: false }), [null, [], 'pulls-unknown']);
  // Nothing in flight to be unsure about: dispatch does not depend on gh. A parked or integrated row is not one.
  assert.deepEqual(step([todo], { ghKnown: false }), ['dispatch', ['T-01'], null]);
  assert.deepEqual(step([['integrated', { prs: [{ number: 3 }] }], ['deferred', { prs: [{ number: 4 }] }], todo], { ghKnown: false }),
    ['dispatch', ['T-03'], null]);
  // The same roadmap with gh answering and no pull request: the row in progress waits, the rest goes.
  assert.deepEqual(step([['in progress'], todo]), ['dispatch', ['T-02'], null]);
});

test('next step: a failing check, or a session working on the row, is not integrate', () => {
  const failing = open({ checks: { failing: ['build'] } });
  assert.equal(step([['in progress', { pulls: [failing] }]]), null);
  assert.equal(step([['in progress', { pulls: [open({ localFailing: ['unit'] })] }]]), null);
  assert.deepEqual(step([['in progress', { pulls: [failing] }], ['in progress', { pulls: [open()] }]]), ['integrate', ['T-02'], null]);
  for (const state of ['working', 'silent']) {
    assert.equal(step([['in progress', { pulls: [open()] }]], { sessions: [{ row: 0, state }] }), null, state);
  }
  // A finished session no longer holds the row.
  assert.deepEqual(step([['in progress', { pulls: [open()] }]], { sessions: [{ row: 0, state: 'waiting' }] }), ['integrate', ['T-01'], null]);
  // Nor does a closed pull request, or a row already integrated (that is a release).
  assert.equal(step([['in progress', { pulls: [open({ state: 'MERGED' })] }]]), null);
  assert.deepEqual(step([['integrated', { pulls: [open()] }]]), ['release', [], null]);
});

test('next step: a pull request against another branch than the row\'s Base branch is not integrate; with none written it is', () => {
  const based = (base, pull) => [['in progress', { pulls: [pull], detail: { baseBranch: base } }]];
  assert.equal(step(based('release/checkout', open({ baseRefName: 'main' }))), null);
  assert.deepEqual(step(based('release/checkout', open())), ['integrate', ['T-01'], null]);
  assert.deepEqual(step(based(null, open({ baseRefName: 'main' }))), ['integrate', ['T-01'], null]);
  // The base of the pull request unknown is not a mismatch.
  assert.deepEqual(step(based('release/checkout', open({ baseRefName: undefined }))), ['integrate', ['T-01'], null]);
});

test('next step: a ship session of the same repo, mode and slug that is not on a row is running; any other is not', () => {
  const rows = [['in progress', { pulls: [open()] }]];
  const running = (session) => step(rows, {}, [session]);
  assert.deepEqual(running(ship('Integrate checkout p2: T-01')), [null, [], 'ship-running']);
  // Linked to no row: `roadmap.sessions` is empty here.
  assert.deepEqual(roadmap(rows).sessions, []);
  for (const other of [
    ship('Integrate other p2'), ship('Dispatch checkout p2: T-01'), ship('Integrate checkout p2', { identity: 'acme/acme-web' }),
    ship('Integrate checkout p2', { state: 'ended' }), ship('Integrate checkout', {}), ship(null),
  ]) {
    assert.deepEqual(running(other), ['integrate', ['T-01'], null], String(other.title));
  }
  assert.deepEqual(step([['todo']], {}, [ship('dispatch checkout p3')]), [null, [], 'ship-running']);
  assert.deepEqual(step([['integrated']], {}, [ship('Release checkout p2')]), [null, [], 'ship-running']);
});

test('next step: a path with a control character has no command and says path; spaces go in as they are', () => {
  for (const bad of ['\u0000', '\n', '\u001b', '\u007f', '\u0085', '\u009f', ' ', ' ']) {
    assert.deepEqual(step([['todo']], { path: `/acme/a${bad}b/ROADMAP.md` }), [null, [], 'path']);
    assert.equal(shipCommand('dispatch', `/acme/a${bad}b/ROADMAP.md`), null);
  }
  const spaced = '/acme/My Plans/checkout v2/ROADMAP.md';
  assert.equal(shipCommand('release', spaced), `/gutix:ship release ${spaced}`);
  assert.deepEqual(step([['todo']], { path: spaced }), ['dispatch', ['T-01'], null]);
});

test('next step: reading it leaves the roadmap, and what waits on you, as they were', () => {
  const made = roadmap([['in progress', { pulls: [open()] }], ['blocked', { depends: 'T-01' }], ['todo']]);
  const before = [JSON.stringify(made), JSON.stringify(needsYou(made)), made.state];
  assert.equal(nextStep(made, { sessions: [ship('Integrate checkout p2')] }).why, 'ship-running');
  assert.equal(nextStep(made).step, 'integrate');
  assert.deepEqual([JSON.stringify(made), JSON.stringify(needsYou(made)), made.state], before);
});
