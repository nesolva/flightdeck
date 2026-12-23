// Autopilot against a stand-in for `claude`, on synthetic repos. Nothing here runs the real one.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { createAutopilot, readOutcome, runArgs, runEnv, waitsOn } from '../src/daemon/autopilot.mjs';
import { configFrom } from '../src/index/config.mjs';
import { openIndex } from '../src/index/db.mjs';
import { answerTask, createPlan, placeOf, planRuns, readPlan, setAutopilot, startTask, stopRuns } from '../src/index/plans.mjs';

// Each folder with its index, closed first: Windows does not remove a file that is open. A process that was stopped may take a
// moment to let go of its folder there.
const temps = [];
after(() => temps.forEach(({ dir, db }) => {
  db.close();
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}));
const windows = process.platform === 'win32';
const DECK = path.resolve('bin/deck.mjs');

// The stand-in does what `FAKE` says for the task named in its prompt, through the real fdeck.
const FAKE = `
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
const args = process.argv.slice(2);
const ref = /on one task: (\\S+)\\.\\n/.exec(args[1])[1];
const session = args[args.indexOf('--session-id') + 1];
const deck = (...argv) => execFileSync(process.execPath, [process.env.DECK, ...argv], { env: { ...process.env, CLAUDE_CODE_SESSION_ID: session }, encoding: 'utf8' });
fs.appendFileSync(process.env.SEEN, JSON.stringify({ ref, args, cwd: process.cwd(), flag: process.env.FLIGHTDECK_AUTOPILOT, nested: process.env.CLAUDECODE ?? null }) + '\\n');
const how = JSON.parse(process.env.HOW)[ref.split(':')[1]] ?? 'done';
const say = (more = {}) => console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, total_cost_usd: 0.25, num_turns: 3, result: 'SECRET', ...more }));
deck('task', 'start', ref);
if (how === 'done') deck('task', 'done', ref, 'Hecho');
if (how === 'ask' && !deck('show', ref, '--json').includes('Azul')) { deck('task', 'ask', ref, '¿Qué color?'); say(); process.exit(0); }
if (how === 'ask') deck('task', 'done', ref, 'Azul');
if (how === 'denied') say({ permission_denials: [{ tool_name: 'Bash', tool_input: { command: 'npm test --token=SECRET' } }] });
else if (how === 'limit') { say({ is_error: true, result: 'usage limit reached' }); process.exit(1); }
else if (how === 'hang') setInterval(() => {}, 1000);
else if (how === 'crash') process.exit(9);
else say();
`;

async function setup({ how = {}, git = true, tasks = ['Uno', 'Dos'], settings = {} } = {}) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fdeck-auto-')));
  const repo = path.join(base, 'acme-shop');
  fs.mkdirSync(repo);
  if (git) {
    const run = (...args) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args]);
    run('init', '-q', '-b', 'main');
    run('commit', '-q', '--allow-empty', '-m', 'first');
  }
  const bin = path.join(base, 'claude.mjs');
  fs.writeFileSync(bin, FAKE);
  const home = path.join(base, 'home');
  const db = await openIndex(home);
  temps.push({ dir: base, db });
  const seen = path.join(base, 'seen');
  const env = { ...process.env, FLIGHTDECK_HOME: home, DECK, SEEN: seen, HOW: JSON.stringify(how), CLAUDECODE: '1', FLIGHTDECK_DESKTOP_SESSIONS: base };
  const { spawn } = await import('node:child_process');
  let clock = 0;
  const logs = [];
  const make = (more = {}) => createAutopilot({
    db, home, env, config: () => configFrom({ autopilot: settings, appearance: { language: 'es' } }), now: () => Date.now() + clock,
    log: (line) => logs.push(line), find: () => 'claude', launch: (_, args, options) => spawn(process.execPath, [bin, ...args], options), ...more,
  });
  const plan = createPlan(db, { title: 'Cuotas', tasks, place: placeOf(db, repo) }, Date.now());
  const until = async (auto, done, what) => {
    for (let i = 0; i < 200; i++) {
      await auto.poke();
      if (done()) return;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.fail(`never: ${what}: ${logs.slice(-3).join(' / ')}`);
  };
  return {
    base, repo, db, home, env, plan, make, until, logs, later: (ms) => (clock += ms),
    statuses: () => readPlan(db, plan.id).tasks.map((task) => task.status), task: (i = 0) => readPlan(db, plan.id).tasks[i],
    seen: () => (fs.existsSync(seen) ? fs.readFileSync(seen, 'utf8').trim().split('\n').map((each) => JSON.parse(each)) : []),
    on: () => setAutopilot(db, plan.id, true, {}, Date.now()),
  };
}

test('off, nothing runs; on, the tasks run in order in the roadmap\'s own worktree', async () => {
  const s = await setup();
  const auto = s.make();
  await auto.poke();
  assert.deepEqual(s.seen(), []);
  s.on();
  await s.until(auto, () => s.statuses().every((status) => status === 'done'), 'both done');
  await s.until(auto, () => planRuns(s.db, s.plan.id).every((run) => run.state === 'done'), 'runs settled');
  const worktree = path.join(s.repo, '.claude', 'worktrees', 'fdeck-cuotas');
  assert.deepEqual(s.seen().map((run) => [run.ref, run.cwd, run.flag, run.nested]), [
    ['acme-shop/cuotas:T-01', worktree, '1', null], ['acme-shop/cuotas:T-02', worktree, '1', null],
  ]);
  assert.equal(execFileSync('git', ['-C', worktree, 'branch', '--show-current'], { encoding: 'utf8' }).trim(), 'fdeck/cuotas');
  assert.deepEqual(planRuns(s.db, s.plan.id).map((run) => [run.cost, run.turns]), [[0.25, 3], [0.25, 3]]);
});

test('a question holds the roadmap until it is answered, and the answer reaches the next run', async () => {
  const s = await setup({ how: { 'T-01': 'ask' }, git: false });
  s.on();
  const auto = s.make();
  await s.until(auto, () => planRuns(s.db, s.plan.id)[0]?.state === 'done', 'asked');
  await auto.poke();
  assert.deepEqual([s.statuses(), s.seen().length], [['needs you', 'todo'], 1]);
  answerTask(s.db, s.plan.id, 'T-01', 'Azul', {}, Date.now());
  await s.until(auto, () => s.statuses().every((status) => status === 'done'), 'went on');
  assert.equal(s.task().result, 'Azul');
  assert.equal(s.seen()[0].cwd, s.repo, 'no git: the folder itself');
});

test('a run that ends without closing its task blocks it, saying why, and nothing else starts', async () => {
  for (const [how, words] of [['denied', /permiso para: Bash\(npm test\)/], ['limit', /usage limit reached/], ['crash', /ended with no result/], ['quiet', /sin cerrar la tarea/]]) {
    const s = await setup({ how: { 'T-01': how }, git: false });
    s.on();
    const auto = s.make();
    await s.until(auto, () => s.statuses()[0] === 'blocked', how);
    await auto.poke();
    assert.match(s.task().question, words);
    assert.ok(!s.task().question.includes('SECRET'));
    assert.equal(s.seen().length, 1);
  }
});

test('a daemon that starts again finds the run it left, and stopping it stops only that', { skip: windows }, async () => {
  const s = await setup({ how: { 'T-01': 'hang' }, git: false });
  s.on();
  const first = s.make();
  await s.until(first, () => s.seen().length, 'started');
  await first.stop();
  const lines = [];
  const second = s.make({ stopRun: async (pid, signal) => { lines.push(signal); process.kill(-pid, signal); } });
  await second.poke();
  assert.deepEqual([s.statuses()[0], s.seen().length, lines], ['in progress', 1, []]);
  assert.equal(stopRuns(s.db, s.plan.id), true);
  await s.until(second, () => s.statuses()[0] === 'blocked', 'stopped');
  assert.deepEqual([lines[0], planRuns(s.db, s.plan.id)[0].state], ['SIGTERM', 'stopped']);
});

test('a pid that is somebody else\'s now is not a run and is never stopped', async () => {
  const s = await setup({ how: { 'T-01': 'done' }, git: false });
  s.on();
  let stops = 0;
  const auto = s.make({ launch: () => ({ pid: process.pid, once() {}, unref() {} }) });
  await auto.poke();
  await auto.stop();
  stopRuns(s.db, s.plan.id);
  await s.make({ stopRun: () => (stops += 1) }).poke();
  assert.deepEqual([stops, s.statuses()[0]], [0, 'blocked']);
});

test('a run past its time is stopped', async () => {
  const s = await setup({ how: { 'T-01': 'hang' }, git: false, settings: { maxMinutes: 5 } });
  s.on();
  const auto = s.make();
  await s.until(auto, () => s.seen().length, 'started');
  s.later(6 * 60_000);
  await s.until(auto, () => s.statuses()[0] === 'blocked', 'stopped');
  assert.match(s.task().question, /tiempo máximo/);
});

// The next ones are what the model found (docs/models/autopilot): each is a counterexample of the code before it.
test('a run whose pid was not kept is found again, and can be stopped', async () => {
  const s = await setup({ how: { 'T-01': 'hang' }, git: false });
  s.on();
  const first = s.make();
  await s.until(first, () => s.seen().length, 'started');
  await first.stop();
  const { pid } = s.db.prepare('SELECT pid FROM plan_runs').get();
  s.db.exec('UPDATE plan_runs SET pid = NULL');
  const second = s.make();
  await second.poke();
  assert.deepEqual([s.statuses()[0], s.seen().length, s.db.prepare('SELECT pid FROM plan_runs').get().pid], ['in progress', 1, pid]);
  stopRuns(s.db, s.plan.id);
  await s.until(second, () => s.statuses()[0] === 'blocked', 'stopped');
  assert.throws(() => process.kill(pid, 0));
});

test('a run ends and holds its task in one write: cut in the middle, it is not run again without the user', async () => {
  const s = await setup({ how: { 'T-01': 'crash' }, git: false });
  s.on();
  s.db.exec("CREATE TEMP TRIGGER cut BEFORE UPDATE ON plan_tasks WHEN NEW.status = 'blocked' BEGIN SELECT RAISE(ABORT, 'cut'); END");
  const first = s.make();
  await s.until(first, () => s.logs.some((line) => line.startsWith('autopilot: failed')), 'cut');
  await first.stop();
  assert.equal(planRuns(s.db, s.plan.id)[0].state, 'running');
  s.db.exec('DROP TRIGGER cut');
  const second = s.make();
  await s.until(second, () => s.statuses()[0] === 'blocked', 'held');
  await second.poke();
  assert.equal(s.seen().length, 1);
});

test('stopped while its worktree is being made, it never starts', async () => {
  const s = await setup();
  s.on();
  let launched = 0;
  const auto = s.make({ launch: () => (launched += 1) });
  const going = auto.poke();
  while (!stopRuns(s.db, s.plan.id)) await new Promise(setImmediate);
  await going;
  assert.deepEqual([launched, s.statuses()[0], planRuns(s.db, s.plan.id)[0].state], [0, 'blocked', 'stopped']);
  assert.match(s.task().question, /^Paraste/);
});

test('a task the user began by hand is the user\'s, and one begun at the last moment holds the roadmap too', async () => {
  const s = await setup({ git: false });
  s.on();
  startTask(s.db, s.plan.id, 'T-01', {}, Date.now());
  await s.make().poke();
  assert.equal(waitsOn(s.db, readPlan(s.db, s.plan.id), { held: () => true }), 'session');
  const late = await setup({ git: false });
  late.on();
  await late.make({ find: () => {
    startTask(late.db, late.plan.id, 'T-01', { session: { tool: 'claude', sessionId: 'mine' } }, Date.now());
    return 'claude';
  } }).poke();
  assert.deepEqual([s.seen(), late.seen(), late.statuses()], [[], [], ['in progress', 'todo']]);
});

test('paused, without claude, or with a live session on it, it waits', async () => {
  const s = await setup({ git: false });
  s.on();
  await s.make({ config: () => configFrom({ autopilot: { enabled: false } }) }).poke();
  const none = s.make({ find: () => null });
  await none.poke();
  assert.deepEqual([none.available(), s.statuses()], [false, ['todo', 'todo']]);
  startTask(s.db, s.plan.id, 'T-01', { session: { tool: 'claude', sessionId: 'mine' } }, Date.now());
  await s.make().poke();
  assert.equal(s.seen().length, 0);
});

test('a run is never given every permission, and its command line holds no text of the task', () => {
  for (const permissionMode of ['bypassPermissions', 'x']) {
    assert.equal(configFrom({ autopilot: { permissionMode } }).autopilot.permissionMode, 'acceptEdits');
  }
  const settings = { ...configFrom({}).autopilot, allowedTools: ['Bash(npm test *)'], maxBudgetUsd: 5 };
  const args = runArgs({ ref: 'acme/x:T-01', sessionId: 's', git: true, settings });
  assert.ok(!args.some((each) => /dangerously|bypass/.test(each)));
  assert.deepEqual(args.slice(-1), ['Bash(npm test *)']);
  assert.deepEqual(Object.keys(runEnv({ Path: '/x', CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: 'a', HOME: '/h' }, '/shim')).sort(), ['FLIGHTDECK_AUTOPILOT', 'HOME', 'Path']);
  assert.equal(readOutcome('/nowhere/x').failed, true);
});
