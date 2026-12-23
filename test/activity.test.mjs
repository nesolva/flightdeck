// What a session is doing, from synthetic task lists and transcripts, and Codex's hooks.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { mergeHooks, planInstall } from '../src/hooks/install.mjs';
import { nextSession } from '../src/hooks/events.mjs';
import { planSkills, writeSkill } from '../src/hooks/skill.mjs';
import { activityOf, createTranscripts, readTasks } from '../src/index/activity.mjs';

const temps = [];
after(() => temps.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true })));
const temp = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fdeck-activity-'));
  temps.push(dir);
  return dir;
};
const write = (file, content) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content));
};
const tool = (name, input, extra = {}) => `${JSON.stringify({
  type: 'assistant', timestamp: '2026-12-01T10:00:00Z', message: { content: [{ type: 'text', text: 'SECRET' }, { type: 'tool_use', name, input }] }, ...extra,
})}\n`;

test('Claude Code\'s task list says what is now and what is next, skipping what waits', () => {
  const dir = temp();
  const put = (id, status, more = {}) => write(path.join(dir, 'tasks', 's1', `${id}.json`), { id: String(id), subject: `Task ${id}`, status, ...more });
  assert.equal(readTasks(dir, 's1'), null);
  put(1, 'completed');
  put(2, 'in_progress', { activeForm: 'Doing two' });
  put(3, 'pending', { blockedBy: ['2'] });
  put(10, 'pending');
  write(path.join(dir, 'tasks', 's1', '4.json'), '{"half');
  write(path.join(dir, 'tasks', 's1', '.lock'), '');
  assert.deepEqual(readTasks(dir, 's1'), { now: 'Doing two', next: 'Task 10', done: 1, total: 4 });
});

test('a transcript gives the last step and no words of anyone, reading only what was added', (t) => {
  const file = path.join(temp(), 'a.jsonl');
  write(file, `${tool('Bash', { command: 'cat /etc/SECRET', description: 'Run the tests' })}not json\n`);
  const read = createTranscripts();
  assert.deepEqual(read(file, 'claude').act, { verb: 'run', what: 'Run the tests', at: Date.parse('2026-12-01T10:00:00Z') });
  const reads = t.mock.method(fs, 'readSync');
  read(file, 'claude');
  assert.equal(reads.mock.callCount(), 0, 'nothing new, nothing read');
  fs.appendFileSync(file, tool('Edit', { file_path: '/home/ana/acme/src/cart.js', new_string: 'SECRET' }));
  fs.appendFileSync(file, tool('Read', { file_path: '/x/side.js' }, { isSidechain: true }));
  fs.appendFileSync(file, tool('Write', { file_path: '/x/half.js' }).slice(0, 60));
  assert.deepEqual([read(file, 'claude').act.verb, read(file, 'claude').act.what], ['edit', 'cart.js']);
  fs.appendFileSync(file, tool('Write', { file_path: '/x/half.js' }).slice(60));
  assert.equal(read(file, 'claude').act.what, 'half.js');
  fs.appendFileSync(file, tool('TodoWrite', { todos: [{ content: 'One', status: 'completed' }, { content: 'Two', activeForm: 'Twoing', status: 'in_progress' }, { content: 'Three', status: 'pending' }] }));
  const found = read(file, 'claude');
  assert.deepEqual(found.steps, { now: 'Twoing', next: 'Three', done: 1, total: 3 });
  assert.ok(!JSON.stringify(found).includes('SECRET'));
  assert.deepEqual(read(path.join(temp(), 'gone'), 'claude'), { act: null, steps: null });
});

test('Codex\'s plan and patches read the same way, and a finished list says nothing about now', () => {
  const file = path.join(temp(), 'r.jsonl');
  const call = (payload) => `${JSON.stringify({ timestamp: '2026-12-01T10:00:00Z', type: 'response_item', payload })}\n`;
  write(file, call({ type: 'function_call', name: 'update_plan', arguments: JSON.stringify({ plan: [{ step: 'A', status: 'completed' }, { step: 'B', status: 'in_progress' }, { step: 'C', status: 'pending' }] }) }) +
    call({ type: 'custom_tool_call', name: 'apply_patch', input: '*** Begin Patch\n*** Update File: src/cart.rs\n+SECRET' }));
  const row = { tool: 'codex', session_id: 'c1', transcript_path: file, state: 'working' };
  const env = { CLAUDE_CONFIG_DIR: temp() };
  assert.deepEqual(activityOf(row, { env }), { now: 'B', next: 'C', done: 1, total: 3, act: { verb: 'edit', what: 'cart.rs', at: Date.parse('2026-12-01T10:00:00Z') } });
  assert.equal(activityOf({ ...row, state: 'ended' }, { env }), null);
  fs.appendFileSync(file, call({ type: 'function_call', name: 'update_plan', arguments: JSON.stringify({ plan: [{ step: 'A', status: 'completed' }] }) }));
  assert.deepEqual([activityOf(row, { env }).now, activityOf(row, { env }).total], [null, 0]);
});

test('Codex\'s events make the same states, with nothing of what was said', () => {
  const at = '2026-12-01T10:00:00Z';
  const step = (previous, event, payload = {}) => nextSession(previous, { tool: 'codex', event, sessionId: 'c1', payload: { cwd: '/w', ...payload }, now: at });
  let s = step(null, 'SessionStart');
  s = step(s, 'UserPromptSubmit', { prompt: 'SECRET', transcript_path: '/t.jsonl' });
  assert.deepEqual([s.state, s.transcriptPath], ['working', '/t.jsonl']);
  assert.equal(step(s, 'PermissionRequest', { tool_name: 'shell' }).state, 'permission');
  assert.equal(step(s, 'Stop', { last_assistant_message: 'Shall I go on with SECRET?' }).reason, 'asked');
  assert.equal(step(s, 'Interrupt').state, 'waiting');
  assert.ok(!JSON.stringify(s).includes('SECRET'));
});

test('Codex\'s hooks go in only where Codex is, beside the user\'s own, and come out whole', () => {
  const base = temp();
  const env = { CODEX_HOME: path.join(base, 'codex'), CLAUDE_CONFIG_DIR: path.join(base, 'claude'), FLIGHTDECK_CURSOR_HOOKS: path.join(base, 'cursor.json') };
  assert.deepEqual(planInstall(env).map((plan) => plan.tool), ['claude', 'cursor']);
  const own = { hooks: { Stop: [{ hooks: [{ type: 'command', command: './mine.sh' }] }] } };
  write(path.join(base, 'codex', 'hooks.json'), own);
  const plan = planInstall(env).find((each) => each.tool === 'codex');
  assert.equal(plan.file, path.join(base, 'codex', 'hooks.json'));
  assert.deepEqual(Object.keys(plan.config), ['hooks'], 'Codex refuses a file with keys it does not know');
  assert.equal(plan.config.hooks.Stop.length, 2);
  assert.deepEqual(mergeHooks(plan.config, 'codex', {}, { remove: true }), own);
});

test('on Windows Claude Code runs node with no shell, and both forms are known as ours', () => {
  const paths = { node: 'C:\\Program Files\\nodejs\\node.exe', script: 'C:\\npm\\flightdeck\\bin\\deck.mjs' };
  const claude = mergeHooks({}, 'claude', paths, { platform: 'win32' });
  assert.deepEqual(claude.hooks.Stop[0].hooks[0], { type: 'command', command: paths.node, args: [paths.script, 'hook', 'claude', 'Stop'], timeout: 5 });
  assert.equal(claude.hooks.PermissionRequest[1].hooks[0].args.at(-1), 'ask');
  const codex = mergeHooks({}, 'codex', paths, { platform: 'win32' });
  assert.equal(codex.hooks.Stop[0].hooks[0].command, `node "${paths.script}" hook codex Stop`);
  for (const [name, config] of [['claude', claude], ['codex', codex]]) {
    assert.deepEqual(mergeHooks(config, name, paths, { platform: 'win32' }), config, 'a second run changes nothing');
    assert.deepEqual(mergeHooks(config, name, paths, { remove: true }), {});
  }
});

test('the skill goes beside each tool\'s settings, and a copy the user changed is kept', () => {
  const base = temp();
  const home = path.join(base, 'home');
  const env = { CLAUDE_CONFIG_DIR: path.join(base, 'claude'), CODEX_HOME: path.join(base, 'none'), FLIGHTDECK_CURSOR_HOOKS: path.join(base, 'cursor.json') };
  const [plan, ...rest] = planSkills(env, home);
  assert.deepEqual([rest.length, plan.changed, plan.file], [0, true, path.join(base, 'claude', 'skills', 'flightdeck', 'SKILL.md')]);
  assert.equal(writeSkill(home, plan), null);
  assert.equal(planSkills(env, home)[0].changed, false);
  fs.appendFileSync(plan.file, '\nmine\n');
  assert.equal(planSkills(env, home, { remove: true })[0].changed, false, 'not ours to delete any more');
  const backup = writeSkill(home, planSkills(env, home)[0]);
  assert.ok(fs.readFileSync(backup, 'utf8').endsWith('mine\n'));
  writeSkill(home, planSkills(env, home, { remove: true })[0]);
  assert.ok(!fs.existsSync(plan.file));
});
