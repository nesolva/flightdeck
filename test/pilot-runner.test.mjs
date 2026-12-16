import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { createRunner } from '../src/pilot/runner.mjs';

const temps = [];
after(() => temps.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true })));

// A `claude` that is a script: it appends its arguments to a log and answers what the test scripted for them. Rules
// match on the first arguments; `responses` are consumed one per call, the last one repeats.
const FAKE = (log, rulesFile, countsFile) => `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ args, cwd: process.cwd() }) + '\\n');
const rules = JSON.parse(fs.readFileSync(${JSON.stringify(rulesFile)}, 'utf8'));
const counts = fs.existsSync(${JSON.stringify(countsFile)}) ? JSON.parse(fs.readFileSync(${JSON.stringify(countsFile)}, 'utf8')) : {};
const at = rules.findIndex((rule) => rule.match.every((word, i) => args[i] === word));
const rule = rules[at] ?? { responses: [{ code: 1, stderr: 'unexpected call' }] };
const n = counts[at] ?? 0;
counts[at] = n + 1;
fs.writeFileSync(${JSON.stringify(countsFile)}, JSON.stringify(counts));
const answer = rule.responses[Math.min(n, rule.responses.length - 1)];
setTimeout(() => {
  if (answer.mark) fs.writeFileSync(answer.mark, 'finished');
  process.stdout.write(answer.stdout ?? '');
  process.stderr.write(answer.stderr ?? '');
  process.exit(answer.code ?? 0);
}, answer.sleep ?? 0);
`;

function setup(rules = []) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fdeck-runner-')));
  temps.push(dir);
  const bin = path.join(dir, 'bin');
  const home = path.join(dir, 'home');
  fs.mkdirSync(bin);
  fs.mkdirSync(home);
  const work = path.join(dir, 'work');
  fs.mkdirSync(work);
  const log = path.join(dir, 'calls.log');
  const rulesFile = path.join(dir, 'rules.json');
  fs.writeFileSync(rulesFile, JSON.stringify(rules));
  fs.writeFileSync(path.join(bin, 'claude'), FAKE(log, rulesFile, path.join(dir, 'counts.json')), { mode: 0o755 });
  const calls = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line)) : []);
  const env = { PATH: bin, HOME: home };
  const runner = (options = {}) => createRunner({ env, sleep: async () => {}, ...options });
  return { dir, bin, home, work, env, calls, runner, rulesFile };
}

const say = (stdout, code = 0, extra = {}) => ({ responses: [{ code, stdout, ...extra }] });
const agentsRule = (...lists) => ({ match: ['agents', '--json', '--all'], responses: lists.map((list) => ({ stdout: typeof list === 'string' ? list : JSON.stringify(list) })) });
const bg = (extra) => ({ kind: 'background', id: 'a1b2c3d4', sessionId: 'sess-1', name: 'Ship acme p1', cwd: '/work/acme-api', ...extra });
const at = (fake, extra) => bg({ cwd: fake.work, ...extra });

const START = {
  cwd: '/work/acme-api',
  name: 'Ship acme-roadmap p1: T-01 · fd-0a1b2c3d',
  model: 'claude-sonnet-5-5',
  settings: { worktree: { bgIsolation: 'none' } },
  prompt: '/gutix:ship dispatch /plans/acme-roadmap\n\nunattended merge=never',
};

test('pilot runner start: passes the arguments of A1 in order, without a shell, and returns the id', async () => {
  const fake = setup([{ match: ['--bg'], ...say('backgrounded · 9f3c2a1b\n') }]);
  const dir = fs.mkdtempSync(path.join(fake.dir, 'cwd-'));
  const marker = path.join(fake.dir, 'pwned');
  const name = `$(touch ${marker}); echo \`x\` · fd-0a1b2c3d`;
  const result = await fake.runner().start({ ...START, cwd: dir, name });
  assert.deepEqual(result, { ok: true, id: '9f3c2a1b' });
  const [call, ...more] = fake.calls();
  assert.equal(more.length, 0);
  assert.deepEqual(call.args, [
    '--bg', '-n', name, '--model', 'claude-sonnet-5-5', '--permission-mode', 'auto',
    '--settings', '{"worktree":{"bgIsolation":"none"}}', START.prompt,
  ]);
  assert.equal(fs.realpathSync(call.cwd), dir);
  assert.equal(fs.existsSync(marker), false);
});

test('pilot runner start: Workspace not trusted is not-trusted, a missing binary is no-claude, any other failure is failed', async () => {
  const untrusted = setup([{ match: ['--bg'], ...say('', 1, { stderr: 'Workspace not trusted: open claude here once\n' }) }]);
  assert.deepEqual(await untrusted.runner().start({ ...START, cwd: untrusted.work }), { ok: false, reason: 'not-trusted' });

  const none = setup();
  fs.rmSync(path.join(none.bin, 'claude'));
  assert.deepEqual(await none.runner().start({ ...START, cwd: none.work }), { ok: false, reason: 'no-claude' });
  assert.equal(await none.runner().list(), null);

  const broken = setup([{ match: ['--bg'], ...say('', 1, { stderr: 'boom' }) }]);
  assert.deepEqual(await broken.runner().start({ ...START, cwd: broken.work }), { ok: false, reason: 'failed' });
  const silent = setup([{ match: ['--bg'], ...say('started something\n') }]);
  assert.deepEqual(await silent.runner().start({ ...START, cwd: silent.work }), { ok: false, reason: 'failed' });
});

test('pilot runner start: finds claude in ~/.local/bin when the PATH it was given has none', async () => {
  const fake = setup([{ match: ['--bg'], ...say('backgrounded · 00ff00ff') }]);
  const local = path.join(fake.home, '.local', 'bin');
  fs.mkdirSync(local, { recursive: true });
  fs.renameSync(path.join(fake.bin, 'claude'), path.join(local, 'claude'));
  assert.deepEqual(await fake.runner().start({ ...START, cwd: fake.work }), { ok: true, id: '00ff00ff' });
});

test('pilot runner start: a call that outlives its limit is killed and reported as failed, never as a session', async () => {
  const fake = setup();
  const late = path.join(fake.dir, 'late');
  fs.writeFileSync(fake.rulesFile, JSON.stringify([{ match: ['--bg'], responses: [{ stdout: 'backgrounded · 9f3c2a1b', sleep: 900, mark: late }] }]));
  const result = await fake.runner({ startTimeoutMs: 150 }).start({ ...START, cwd: fake.work });
  assert.deepEqual(result, { ok: false, reason: 'failed', timedOut: true });
  await new Promise((resolve) => setTimeout(resolve, 1200));
  assert.equal(fs.existsSync(late), false, 'the child was still running after the limit');
});

test('pilot runner start: a name, model or prompt that claude would read as an option is never run', async () => {
  const fake = setup([{ match: ['--bg'], ...say('backgrounded · 9f3c2a1b') }]);
  for (const bad of [{ prompt: '--dangerously-skip-permissions' }, { name: '-n' }, { model: '' }]) {
    assert.deepEqual(await fake.runner().start({ ...START, ...bad }), { ok: false, reason: 'failed' });
  }
  assert.equal(fake.calls().length, 0);
});

test('pilot runner start: a folder that is gone is failed, not a missing claude', async () => {
  const fake = setup([{ match: ['--bg'], ...say('backgrounded · 9f3c2a1b') }]);
  assert.deepEqual(await fake.runner().start({ ...START, cwd: path.join(fake.dir, 'gone') }), { ok: false, reason: 'failed' });
  assert.equal(fake.calls().length, 0);
});

test('pilot runner list: translates every state of A2 and keeps only background sessions', async () => {
  const cases = [
    [{ state: 'working', status: 'busy' }, 'busy'],
    [{ state: 'blocked', status: 'waiting', waitingFor: 'input needed' }, 'question'],
    [{ state: 'blocked', status: 'waiting', waitingFor: 'permission prompt' }, 'permission'],
    [{ state: 'blocked', status: 'waiting', waitingFor: 'something else' }, 'waiting'],
    [{ state: 'working', status: 'idle' }, 'ended'],
    [{ state: 'blocked', status: 'idle' }, 'ended'],
    [{ state: 'done', status: 'busy' }, 'ended'],
    [{ state: 'failed', status: 'busy' }, 'ended'],
    [{ state: 'stopped', status: 'waiting', waitingFor: 'input needed' }, 'ended'],
    [{ state: 'something-new' }, 'busy'],
  ];
  const sessions = cases.map(([fields], i) => bg({ id: `0000000${i}`, sessionId: `sess-${i}`, ...fields }));
  const fake = setup([agentsRule([...sessions, { kind: 'interactive', sessionId: 'x', status: 'busy' }, bg({ id: undefined, sessionId: undefined })])]);
  const listed = await fake.runner().list();
  assert.deepEqual(listed.map((entry) => entry.turn), cases.map(([, turn]) => turn));
  assert.deepEqual(listed[0], { id: '00000000', sessionId: 'sess-0', name: 'Ship acme p1', cwd: '/work/acme-api', turn: 'busy' });
  assert.deepEqual(fake.calls().map((call) => call.args), [['agents', '--json', '--all']]);
});

test('pilot runner list: broken JSON, another shape or a non-zero exit is null, not an empty list', async () => {
  for (const rule of [say('{not json'), say('{"agents":[]}'), say('[]', 1), say('')]) {
    const fake = setup([{ match: ['agents'], ...rule }]);
    assert.equal(await fake.runner().list(), null);
  }
  assert.deepEqual(await setup([agentsRule([])]).runner().list(), []);
});

test('pilot runner resume: another actor holds the row, so nothing is stopped or started', async () => {
  const fake = setup([agentsRule([bg({ state: 'stopped', status: 'idle' })])]);
  let asked = 0;
  const claim = () => { asked += 1; return false; };
  assert.deepEqual(await fake.runner({ claim }).resume(at(fake), 'continue'), { ok: false, reason: 'not-claimed' });
  assert.equal(asked, 1);
  assert.deepEqual(await fake.runner().resume(at(fake), 'continue'), { ok: false, reason: 'not-claimed' });
  assert.equal(fake.calls().length, 0);
});

test('pilot runner resume: claims the row first, then stops, checks the list and only then resumes', async () => {
  const fake = setup([
    { match: ['stop'], ...say('') },
    agentsRule([bg({ state: 'working', status: 'busy' })], [bg({ state: 'stopped', status: 'idle' })]),
    { match: ['--bg', '--resume'], ...say('backgrounded · a1b2c3d4') },
  ]);
  const seen = [];
  const claim = (session) => { seen.push({ session, callsBefore: fake.calls().length }); return true; };
  const result = await fake.runner({ claim }).resume(at(fake), 'Go on with the plan.');
  assert.deepEqual(result, { ok: true, id: 'a1b2c3d4' });
  assert.deepEqual(seen, [{ session: { id: 'a1b2c3d4', sessionId: 'sess-1' }, callsBefore: 0 }]);
  assert.deepEqual(fake.calls().map((call) => call.args), [
    ['stop', 'a1b2c3d4'],
    ['agents', '--json', '--all'],
    ['agents', '--json', '--all'],
    ['--bg', '--resume', 'sess-1', 'Go on with the plan.'],
  ]);
});

test('pilot runner resume: a session still alive after the stop is never resumed', async () => {
  // `working` + `idle` is a turn that ended, not a process that is gone.
  const stillThere = [bg({ state: 'working', status: 'idle' })];
  const fake = setup([{ match: ['stop'], ...say('') }, agentsRule(stillThere), { match: ['--bg'], ...say('backgrounded · ffffffff') }]);
  const result = await fake.runner({ claim: () => true, stopChecks: 3 }).resume(at(fake), 'continue');
  assert.deepEqual(result, { ok: false, reason: 'alive' });
  assert.equal(fake.calls().filter((call) => call.args.includes('--resume')).length, 0);
  assert.equal(fake.calls().filter((call) => call.args[0] === 'agents').length, 3);
});

test('pilot runner resume: a list that does not answer is not proof that the session is gone', async () => {
  const fake = setup([{ match: ['stop'], ...say('') }, { match: ['agents'], ...say('', 1) }, { match: ['--bg'], ...say('backgrounded · ffffffff') }]);
  assert.deepEqual(await fake.runner({ claim: () => true }).resume(at(fake), 'continue'), { ok: false, reason: 'unknown' });
  assert.equal(fake.calls().filter((call) => call.args.includes('--resume')).length, 0);
});

test('pilot runner resume: a session that is not in the list at all is not alive', async () => {
  const fake = setup([{ match: ['stop'], ...say('', 1, { stderr: 'no such session' }) }, agentsRule([]), { match: ['--bg', '--resume'], ...say('backgrounded · a1b2c3d4') }]);
  assert.deepEqual(await fake.runner({ claim: () => true }).resume(at(fake), 'continue'), { ok: true, id: 'a1b2c3d4' });
});

test('pilot runner remove: runs only `claude rm <id>` and returns why claude refused', async () => {
  const fake = setup([{ match: ['rm'], responses: [{ code: 0 }, { code: 1, stderr: 'a1b2c3d4 has commits that are not pushed\nuse --discard-unpushed to delete them anyway\n' }] }]);
  const runner = fake.runner();
  assert.deepEqual(await runner.remove('a1b2c3d4'), { ok: true });
  assert.deepEqual(await runner.remove('a1b2c3d4'), { ok: false, reason: 'a1b2c3d4 has commits that are not pushed' });
  assert.deepEqual(await runner.remove('--discard-unpushed'), { ok: false, reason: 'failed' });
  assert.deepEqual(fake.calls().map((call) => call.args), [['rm', 'a1b2c3d4'], ['rm', 'a1b2c3d4']]);
});

test('pilot runner stop: runs `claude stop <id>`', async () => {
  const fake = setup([{ match: ['stop'], ...say('') }]);
  assert.deepEqual(await fake.runner().stop('a1b2c3d4'), { ok: true });
  assert.deepEqual(fake.calls().map((call) => call.args), [['stop', 'a1b2c3d4']]);
});

test('pilot runner api: only a needs that starts with API unavailable is true; a missing, broken or odd file is unknown', () => {
  const fake = setup();
  const runner = fake.runner();
  const job = (id, content) => {
    const dir = path.join(fake.home, '.claude', 'jobs', id);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'state.json'), content);
  };
  job('aaaaaaa1', JSON.stringify({ state: 'blocked', needs: 'API unavailable — retry · 12:00' }));
  job('aaaaaaa2', JSON.stringify({ state: 'blocked', needs: 'a question for you' }));
  job('aaaaaaa3', '{broken');
  job('aaaaaaa4', JSON.stringify({ state: 'working' }));
  job('aaaaaaa5', JSON.stringify({ needs: { text: 'API unavailable' } }));
  job('aaaaaaa6', '["API unavailable"]');
  assert.equal(runner.apiDown('aaaaaaa1'), true);
  assert.equal(runner.apiDown('aaaaaaa2'), false);
  for (const id of ['aaaaaaa3', 'aaaaaaa4', 'aaaaaaa5', 'aaaaaaa6', 'bbbbbbbb', '../../x']) assert.equal(runner.apiDown(id), null, id);
});
