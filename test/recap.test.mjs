// The last days in numbers, from a synthetic repo with real git and synthetic transcripts.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { main } from '../src/cli/_main.mjs';
import { createUsage } from '../src/collect/usage.mjs';

const temps = [];
after(() => temps.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true })));
const DAY = 24 * 60 * 60 * 1000;
const at = (days) => new Date(Date.now() - days * DAY).toISOString();
const write = (file, content) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content));
};
const lines = (...each) => each.map((one) => (typeof one === 'string' ? one : JSON.stringify(one))).join('\n').concat('\n');
const said = (id, usage, { when = at(1), model = 'claude-test-1', type = 'assistant' } = {}) =>
  ({ type, timestamp: when, message: { id, model, content: [{ type: 'text', text: 'SECRET' }], usage } });
const counted = (input, cached, output, when = at(1)) =>
  ({ type: 'event_msg', timestamp: when, payload: { type: 'token_count', info: { total_token_usage: { input_tokens: input, cached_input_tokens: cached, output_tokens: output } } } });

function workspace() {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fdeck-recap-')));
  temps.push(base);
  const repo = path.join(base, 'projects', 'acme-shop');
  fs.mkdirSync(repo, { recursive: true });
  const home = path.join(base, 'home');
  write(path.join(home, 'config.json'), { roots: [path.join(base, 'projects')] });
  const env = {
    FLIGHTDECK_HOME: home, FLIGHTDECK_DESKTOP_SESSIONS: path.join(base, 'none'), CLAUDE_CONFIG_DIR: path.join(base, 'claude'), CODEX_HOME: path.join(base, 'codex'),
    PATH: process.env.PATH, ...(process.env.SystemRoot && { SystemRoot: process.env.SystemRoot }), HOME: base, USERPROFILE: base, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: path.join(base, 'gitconfig'),
  };
  const git = (args, more = {}) => execFileSync('git', args, { cwd: repo, env: { ...env, ...more }, stdio: 'pipe' });
  const commit = (days, files, author = 'Ana Acme <ana@acme.test>') => {
    for (const [name, count] of Object.entries(files)) write(path.join(repo, name), 'line\n'.repeat(count));
    git(['add', '-A']);
    git(['commit', '-q', '-m', 'work', `--author=${author}`], { GIT_COMMITTER_DATE: at(days), GIT_AUTHOR_DATE: at(days) });
  };
  const run = async (...argv) => {
    let out = '';
    let err = '';
    const code = await main(argv, { env, cwd: repo, stdout: { write: (text) => (out += text) }, stderr: { write: (text) => (err += text) } });
    return { code, out, err };
  };
  const recap = async (period = 'week') => JSON.parse((await run('recap', period, '--json')).out);
  return { base, repo, env, git, commit, run, recap };
}

test('tokens: one answer counts once with its last numbers, also in a resumed copy, and what is read again does not', async () => {
  const { env } = workspace();
  const file = (name) => path.join(env.CLAUDE_CONFIG_DIR, 'projects', 'p', name);
  const first = said('m1', { input_tokens: 10, cache_creation_input_tokens: 100, cache_read_input_tokens: 9000, output_tokens: 1 });
  const last = said('m1', { input_tokens: 10, cache_creation_input_tokens: 100, cache_read_input_tokens: 9000, output_tokens: 40 });
  write(file('a.jsonl'), lines(first, '{"usage" half', last, said('old', { output_tokens: 7 }, { when: at(20) }), said('no', { output_tokens: 7 }, { type: 'user' }), said('fake', { output_tokens: 7 }, { model: '<synthetic>' })));
  write(file('b.jsonl'), lines(last, said('m2', { output_tokens: 50 }, { model: 'claude-test-2' })));
  write(file('b/subagents/agent-1.jsonl'), lines({ ...said('m3', { output_tokens: 5 }), isSidechain: true }));
  // The same total twice, then more, then a session that starts again.
  write(path.join(env.CODEX_HOME, 'sessions', '2026', '12', '01', 'rollout-1.jsonl'), lines(
    { type: 'turn_context', payload: { model: 'codex-test-1' } }, { type: 'event_msg', payload: { type: 'token_count', info: null } },
    counted(1000, 900, 20), counted(1000, 900, 20), counted(2500, 2000, 100), counted(60, 0, 10)));
  const read = createUsage();
  const used = await read({ env, from: Date.now() - 7 * DAY, to: Date.now() });
  const total = (list) => list.reduce((sum, each) => sum + each.tokens, 0);
  assert.equal(total(used.claude), 150 + 50 + 5);
  assert.equal(total(used.codex), 120 + 480 + 70);
  assert.deepEqual([...new Set(used.codex.map((each) => each.model))], ['codex-test-1']);
  assert.doesNotMatch(JSON.stringify(used), /SECRET/);
  // Only what changed is read again.
  fs.appendFileSync(file('b.jsonl'), lines(said('m4', { output_tokens: 1000 })));
  assert.equal(total((await read({ env, from: Date.now() - 7 * DAY, to: Date.now() })).claude), 1205);
});

test('lines: the user\'s own commits on the default branch, once, without what a tool wrote', async () => {
  const { git, commit, run, recap } = workspace();
  git(['init', '-q', '-b', 'main']);
  git(['config', 'user.name', 'Ana Acme']);
  git(['config', 'user.email', 'ana@acme.test']);
  commit(40, { 'old.js': 500 });
  commit(12, { 'before.js': 30 });
  commit(2, { 'a.js': 10, 'package-lock.json': 9000, 'web/dist/app.js': 700, 'web/app.min.js': 80 });
  commit(1, { 'b.js': 4 }, 'Ana Acme <ana@users.noreply.example>');
  commit(1, { 'c.js': 400 }, 'Bob Globex <bob@globex.test>');
  git(['switch', '-q', '-c', 'feat/x']);
  commit(1, { 'd.js': 60 });
  assert.equal((await run('reindex')).code, 0);
  assert.deepEqual((await recap()).lines, { added: 14, removed: 0, commits: 2 });
  assert.deepEqual((await recap('month')).lines, { added: 44, removed: 0, commits: 3 });
});

test('recap counts what was finished, and says null for what it cannot know', async () => {
  const { base, run, recap, env } = workspace();
  write(path.join(base, 'plan.json'), { title: 'Ship the cart', tasks: [{ title: 'One' }, { title: 'Two' }] });
  assert.equal((await run('plan', 'new', '--from', path.join(base, 'plan.json'))).code, 0);
  await run('task', 'done', 'T-01', 'Done');
  const half = await recap();
  assert.deepEqual([half.roadmaps, half.tasks, half.lines, half.tokens, half.days], [0, 1, null, null, { active: 1, total: 7 }]);
  write(path.join(base, 'shot.png'), 'x');
  for (const name of ['Cart', 'Cart', 'Checkout']) await run('result', 'add', 'T-02', path.join(base, 'shot.png'), '--name', name);
  await run('task', 'done', 'T-02', 'Done');
  write(path.join(env.CLAUDE_CONFIG_DIR, 'projects', 'p', 'a.jsonl'), lines(said('m1', { output_tokens: 1234567 }, { when: at(0) })));
  const all = await recap();
  // Versions of one result are one result.
  assert.deepEqual([all.roadmaps, all.tasks, all.results, all.tokens.total, all.agents], [1, 2, 2, 1234567, ['claude']]);
  assert.deepEqual(all.finished, [{ title: 'Ship the cart', project: 'acme-shop' }]);
  const text = (await run('recap')).out;
  assert.match(text, /roadmaps finished {2}1\n/);
  assert.match(text, /lines of code {6}unknown/);
  assert.match(text, /1,234,567 {2}claude-test-1/);
  assert.equal((await run('recap', 'year')).code, 2);
});
