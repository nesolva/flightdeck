// The autopilot's lock and settings: the INSERT on a unique index is the lock, so two connections cannot both hold a
// key. Everything runs on scratch data dirs with synthetic roadmaps.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, test } from 'node:test';
import { configFrom, loadConfig } from '../src/index/config.mjs';
import { openIndex } from '../src/index/db.mjs';
import { addSnooze } from '../src/index/snoozes.mjs';
import { addDrop, listDrops } from '../src/index/drops.mjs';
import { mergePolicy } from '../src/pilot/policy.mjs';
import { activeRuns, attach, claim, enabledRoadmaps, finish, setEnabled } from '../src/pilot/store.mjs';

const temps = [];
after(() => temps.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true })));

const tempHome = () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fdeck-pilot-')));
  temps.push(dir);
  return path.join(dir, 'home');
};

const PLAN = '/work/acme-api/docs/features/billing/ROADMAP.md';
const OTHER = '/work/globex-web/docs/features/search/ROADMAP.md';

test('pilot claim: a second connection cannot hold the same step or the same task, and gets null, not an error', async () => {
  const home = tempHome();
  const one = await openIndex(home);
  const two = await openIndex(home);

  const first = claim(one, { path: PLAN, kind: 'step', step: 'dispatch' }, 1000);
  assert.equal(first.state, 'claimed');
  assert.match(first.id, /^[0-9a-f]{8}$/);
  // Another step of the same roadmap is the same key: one step at a time per roadmap.
  assert.equal(claim(two, { path: PLAN, kind: 'step', step: 'integrate' }, 1001), null);
  // Another roadmap is another key.
  assert.ok(claim(two, { path: OTHER, kind: 'step', step: 'dispatch' }, 1002));

  const worker = claim(one, { path: PLAN, kind: 'worker', task: 'T-01' }, 1003);
  assert.ok(worker);
  assert.equal(claim(two, { path: PLAN, kind: 'worker', task: 'T-01' }, 1004), null);
  // A step and a worker of one roadmap, and two workers with different tasks, live side by side.
  assert.ok(claim(two, { path: PLAN, kind: 'worker', task: 'T-02' }, 1005));
  assert.equal(activeRuns(one, PLAN).length, 3);
  assert.equal(activeRuns(two).length, 4);
  one.close();
  two.close();
});

test('pilot claim: every active state holds the key, and an ended run lets it be claimed again', async () => {
  const home = tempHome();
  const db = await openIndex(home);
  const run = claim(db, { path: PLAN, kind: 'step', step: 'dispatch' }, 1000);

  for (const state of ['running', 'resuming', 'asking', 'asleep', 'handed', 'claimed']) {
    assert.equal(attach(db, run.id, { state }), true);
    assert.equal(claim(db, { path: PLAN, kind: 'step', step: 'dispatch' }, 1001), null, state);
  }
  assert.equal(finish(db, run.id, { state: 'failed', reason: 'no-session' }, 2000), true);
  // It finishes once, and only while active.
  assert.equal(finish(db, run.id, { state: 'ended' }, 3000), false);
  assert.equal(attach(db, run.id, { bgId: 'late' }), false);
  const again = claim(db, { path: PLAN, kind: 'step', step: 'dispatch' }, 4000);
  assert.ok(again);
  assert.notEqual(again.id, run.id);
  assert.deepEqual(activeRuns(db).map((each) => each.id), [again.id]);
  db.close();
});

test('pilot claim: attach records what the start returned, and a stale version loses', async () => {
  const home = tempHome();
  const db = await openIndex(home);
  const run = claim(db, { path: PLAN, kind: 'worker', task: 'T-03' }, 1000);
  assert.equal(run.version, 0);

  assert.equal(attach(db, run.id, { bgId: 'bg-1', sessionId: 'cli-1', worktree: '/work/acme-api/.claude/worktrees/t-03', state: 'running', version: 0 }), true);
  // The actor that read version 0 after somebody else moved the row does nothing.
  assert.equal(attach(db, run.id, { state: 'resuming', version: 0 }), false);
  assert.equal(finish(db, run.id, { state: 'stopped', version: 0 }, 2000), false);
  const [held] = activeRuns(db);
  assert.deepEqual([held.state, held.bg_id, held.session_id, held.version], ['running', 'bg-1', 'cli-1', 1]);
  assert.equal(attach(db, run.id, { state: 'resuming', version: 1 }), true);
  assert.equal(finish(db, run.id, { state: 'ended', reason: 'done', version: 2 }, 2000), true);
  assert.equal(activeRuns(db).length, 0);
  db.close();
});

test('pilot switch: it is per roadmap and survives turning it off and on', async () => {
  const home = tempHome();
  const db = await openIndex(home);
  setEnabled(db, PLAN, true, 1);
  setEnabled(db, OTHER, true, 2);
  setEnabled(db, PLAN, false, 3);
  assert.deepEqual(enabledRoadmaps(db), [OTHER]);
  setEnabled(db, PLAN, true, 4);
  assert.deepEqual(enabledRoadmaps(db), [PLAN, OTHER]);
  db.close();
});

test('pilot merge policy: the exact repo beats the owner, and anything unclear is never', () => {
  const config = {
    pilot: { merge: { Acme: 'after-review', 'acme/billing': 'never', 'globex/web': 'after-review', odd: 'always', 'odd/repo': 'after-review', 'globex': 'sure' } },
  };
  assert.equal(mergePolicy(config, 'acme/api'), 'after-review');
  assert.equal(mergePolicy(config, 'ACME/API'), 'after-review');
  assert.equal(mergePolicy(config, 'Acme/Billing'), 'never');
  assert.equal(mergePolicy(config, 'globex/web'), 'after-review');
  assert.equal(mergePolicy(config, 'globex/other'), 'never');
  assert.equal(mergePolicy(config, 'odd/repo'), 'after-review');
  assert.equal(mergePolicy(config, 'odd/other'), 'never');
  assert.equal(mergePolicy(config, 'initech/api'), 'never');
  // No GitHub remote, or something that is not owner/repo.
  for (const slug of [null, undefined, '', 'acme', 'acme/', '/api', 'a/b/c', 42]) assert.equal(mergePolicy(config, slug), 'never', String(slug));
  // No `merge`, or one that is not a map.
  for (const bad of [{}, { pilot: {} }, { pilot: { merge: null } }, { pilot: { merge: ['acme'] } }, { pilot: { merge: 'acme' } }, null]) {
    assert.equal(mergePolicy(bad, 'acme/api'), 'never');
  }
});

test('pilot config: no pilot key means off with the default limits, and a wrong value falls back with a warning', () => {
  const heard = [];
  const warn = (message) => heard.push(message);
  const fresh = configFrom({}, { warn }).pilot;
  assert.deepEqual(fresh, {
    enabled: false, maxSessions: 4, maxPerRepo: 3, usageStop: { fiveHour: 85, sevenDay: 90 },
    models: { step: 'sonnet', worker: 'sonnet', release: 'opus' }, merge: {},
  });
  assert.deepEqual(heard, []);

  const mine = configFrom({ pilot: { maxSessions: 6, usageStop: { fiveHour: 70 }, merge: { acme: 'after-review' } } }, { warn }).pilot;
  assert.deepEqual([mine.maxSessions, mine.maxPerRepo, mine.usageStop, mine.merge], [6, 3, { fiveHour: 70, sevenDay: 90 }, { acme: 'after-review' }]);
  assert.deepEqual(heard, []);

  const broken = configFrom({
    pilot: { enabled: 'yes', maxSessions: 0, maxPerRepo: '3', usageStop: { fiveHour: 140, sevenDay: 'x' }, models: { step: 7, release: 'opus-x' }, merge: [1] },
  }, { warn }).pilot;
  assert.deepEqual([broken.enabled, broken.maxSessions, broken.maxPerRepo, broken.usageStop, broken.models.step, broken.models.release, broken.merge],
    [false, 4, 3, { fiveHour: 85, sevenDay: 90 }, 'sonnet', 'opus-x', {}]);
  assert.equal(heard.length, 7);
  assert.ok(heard.every((message) => message.startsWith('pilot.')));
  // The file's own words never come back in a warning.
  assert.ok(heard.every((message) => !/"yes"|140/.test(message)));

  heard.length = 0;
  assert.equal(configFrom({ pilot: 'on' }, { warn }).pilot.maxSessions, 4);
  assert.equal(heard.length, 1);
});

test('pilot config: an edited file is read as the loader reads it', () => {
  const home = tempHome();
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ pilot: { maxPerRepo: 99, merge: { Globex: 'after-review' } } }));
  const heard = [];
  const config = loadConfig(home, { warn: (message) => heard.push(message) });
  assert.equal(config.pilot.maxPerRepo, 3);
  assert.equal(mergePolicy(config, 'globex/web'), 'after-review');
  assert.equal(heard.length, 1);
});

test('pilot migration: a database at 009 climbs to 010 and keeps snoozes, sessions and drops', async () => {
  const home = tempHome();
  fs.mkdirSync(home, { recursive: true });
  const old = new DatabaseSync(path.join(home, 'index.sqlite'));
  for (const name of ['001-roadmaps', '002-sessions', '003-cache', '004-snoozes', '005-closed-sessions', '006-last-good', '007-roadmap-replaced', '008-desktop-parent', '009-drops']) {
    old.exec((await import(`../src/index/migrations/${name}.mjs`)).default);
  }
  old.exec('PRAGMA user_version = 9');
  addSnooze(old, { target: { kind: 'task', path: PLAN, tid: 'T-01' }, label: 'T-01', mode: '1h' }, 5);
  addDrop(old, { path: OTHER, ref: 'acme/globex-web', reason: 'replaced' }, 6);
  old.prepare("INSERT INTO sessions (tool, session_id, state, pending, asked_flag, cwd) VALUES ('claude', 'cli-keep', 'ended', 0, 0, '/work/acme-api')").run();
  old.close();

  const db = await openIndex(home);
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, 10);
  assert.equal(db.prepare('SELECT count(*) AS n FROM snoozes').get().n, 1);
  assert.equal(db.prepare("SELECT count(*) AS n FROM sessions WHERE session_id = 'cli-keep'").get().n, 1);
  assert.deepEqual(listDrops(db).map((drop) => drop.path), [OTHER]);
  assert.ok(claim(db, { path: PLAN, kind: 'step', step: 'dispatch' }, 7));
  db.close();
});
