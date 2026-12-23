// Flightdeck's own roadmaps through the real commands, on a synthetic repo and data dir.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { main } from '../src/cli/_main.mjs';
import { openIndex } from '../src/index/db.mjs';
import { linkSession } from '../src/index/link.mjs';
import { parseRoadmap } from '../src/index/parse.mjs';
import { loadConfig } from '../src/index/config.mjs';
import { loadRoadmaps } from '../src/index/query.mjs';

const temps = [];
after(() => temps.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true })));
const write = (file, content) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content));
};

function workspace({ git = true } = {}) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fdeck-plans-')));
  temps.push(base);
  const repo = path.join(base, 'projects', 'acme-shop');
  fs.mkdirSync(repo, { recursive: true });
  if (git) {
    write(path.join(repo, '.git', 'config'), '[remote "origin"]\n\turl = https://github.com/acme/acme-shop.git\n');
    write(path.join(repo, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  }
  const home = path.join(base, 'home');
  write(path.join(home, 'config.json'), { roots: [path.join(base, 'projects')] });
  const env = { FLIGHTDECK_HOME: home, FLIGHTDECK_DESKTOP_SESSIONS: path.join(base, 'none'), PATH: path.join(base, 'bin') };
  const as = (session) => async (...argv) => {
    let out = '';
    let err = '';
    const code = await main(argv, {
      env: { ...env, ...(session ? { CLAUDE_CODE_SESSION_ID: session } : {}) }, cwd: repo,
      stdout: { write: (t) => (out += t) }, stderr: { write: (t) => (err += t) },
    });
    return { code, out, err, lines: out.split('\n').filter(Boolean), json: () => out.split('\n').filter(Boolean).map((each) => JSON.parse(each)) };
  };
  return { base, repo, home, env, as, user: as(null) };
}
const session = (ws, id, state, extra = {}) => write(path.join(ws.home, 'sessions', `claude-${id}.json`), {
  tool: 'claude', sessionId: id, state, reason: null, since: new Date().toISOString(), lastEvent: new Date().toISOString(), cwd: ws.repo, ...extra,
});

test('a roadmap is made without scanning, files or gutix, and an agent takes its tasks in order', async () => {
  const ws = workspace();
  const before = fs.readdirSync(ws.repo);
  const made = await ws.user('plan', 'new', 'Checkout: pagos en cuotas', '--goal', 'Pagar en cuotas', '--task', 'Modelo', '--task', 'Pantalla', '--json');
  assert.equal(made.code, 0);
  assert.deepEqual(made.json().map((each) => each.ref ?? each.id), Array(3).fill('acme-shop/checkout-pagos-en-cuotas'));
  assert.deepEqual(fs.readdirSync(ws.repo), before, 'nothing is written in the project');

  const agent = ws.as('sess-1');
  const taken = await agent('plan', 'next', '--claim');
  assert.match(taken.lines[0], /:T-01 {2}in progress {2}Modelo$/);
  await agent('task', 'note', 'T-01', 'Escribo la migración');
  const [row] = (await agent('show', 'acme-shop/checkout-pagos-en-cuotas:T-01', '--json')).json();
  assert.deepEqual([row.status, row.note], ['in progress', 'Escribo la migración']);
  assert.match((await agent('task', 'done', 'T-01', 'Tabla y pruebas', '--pr', '12')).out, /done · 1 left/);
  assert.match((await agent('plan', 'next', '--claim')).lines[0], /T-02 {2}in progress/);
  await agent('task', 'done', 'T-02');
  const [roadmap] = (await ws.user('roadmaps', '--json', '--all')).json();
  assert.deepEqual([roadmap.state, roadmap.merged, roadmap.total, roadmap.source, roadmap.path], ['done', 2, 2, 'flightdeck', null]);
  assert.equal((await agent('plan', 'next')).code, 1, 'nothing unfinished here any more');
});

test('a question waits for the user, is listed with its words, and its answer reaches whoever goes on', async () => {
  const ws = workspace();
  await ws.user('plan', 'new', 'Cuotas', '--task', 'Reglas');
  const agent = ws.as('sess-1');
  await agent('plan', 'next', '--claim');
  await agent('task', 'ask', 'T-01', '¿Con interés?');
  const waiting = await ws.user('waiting', '--json');
  assert.deepEqual(waiting.json().map((each) => [each.status, each.id, each.question]), [['needs you', 'T-01', '¿Con interés?']]);
  assert.equal((await agent('plan', 'next', '--claim')).code, 3, 'it cannot go on alone');
  assert.equal((await ws.user('task', 'answer', 'T-01', 'Sin interés')).code, 0);
  assert.equal((await ws.user('task', 'answer', 'T-01', 'otra')).code, 1, 'nobody waits any more');
  const next = await ws.as('sess-2')('plan', 'next', '--claim');
  assert.ok(next.lines.includes('asked: ¿Con interés?') && next.lines.includes('the user answered: Sin interés'));
});

test('ask --wait goes on in the same turn with the answer, and exits 3 without one', async () => {
  const ws = workspace();
  await ws.user('plan', 'new', 'Cuotas', '--task', 'Reglas');
  const agent = ws.as('sess-1');
  await agent('plan', 'next', '--claim');
  const waiting = agent('task', 'ask', 'T-01', '¿A o B?', '--wait', '20');
  await new Promise((resolve) => setTimeout(resolve, 200));
  await ws.user('task', 'answer', 'T-01', 'B');
  const answered = await waiting;
  assert.deepEqual([answered.code, answered.out.trim().endsWith('the user answered: B')], [0, true]);
  const [row] = (await agent('show', 'acme-shop/cuotas:T-01', '--json')).json();
  assert.equal(row.status, 'in progress', 'it is this session\'s again');
  assert.equal((await agent('task', 'ask', 'T-01', '¿C?', '--wait', '1')).code, 3);
});

test('two agents never take the same task, and one a dead session left is free', async () => {
  const ws = workspace();
  await ws.user('plan', 'new', 'Cuotas', '--task', 'Uno', '--task', 'Dos');
  session(ws, 'sess-1', 'working');
  session(ws, 'sess-2', 'working');
  const taken = await Promise.all(['sess-1', 'sess-2'].map((id) => ws.as(id)('plan', 'next', '--claim', '--json')));
  assert.deepEqual(taken.map((each) => each.json()[0].id).sort(), ['T-01', 'T-02']);
  const third = ws.as('sess-3');
  assert.equal((await third('task', 'start', 'T-01')).code, 1);
  assert.equal((await third('plan', 'next', '--claim')).code, 3);
  session(ws, 'sess-1', 'ended');
  assert.equal((await third('plan', 'next', '--claim', '--json')).json()[0].session.id, 'sess-3');
});

test('dependencies hold a task back, and one that would go round is refused whole', async () => {
  const ws = workspace();
  const from = (value) => {
    write(path.join(ws.repo, 'plan.json'), value);
    return ws.user('plan', 'new', '--from', 'plan.json');
  };
  const round = await from({ title: 'X', tasks: [{ id: 'T-01', title: 'a', depends: ['T-02'] }, { id: 'T-02', title: 'b', depends: ['T-01'] }] });
  assert.deepEqual([round.code, /depending on itself/.test(round.err)], [2, true]);
  assert.equal((await from({ title: 'X', tasks: [{ title: 'a', depends: ['T-09'] }] })).code, 2);
  assert.equal((await ws.user('plan', 'list')).code, 3, 'nothing was left behind');
  await from({ title: 'X', tasks: [{ title: 'a', phase: 'Base', criteria: ['one', 'two'] }, { title: 'b', depends: ['T-01'] }] });
  assert.equal((await ws.user('task', 'start', 'T-02')).code, 1);
  const checked = await ws.user('task', 'check', 'T-01', '2');
  assert.match(checked.out, /1\/2 criteria checked/);
  assert.match((await ws.user('task', 'done', 'T-01')).err, /1 of its 2 criteria are not checked/);
  assert.equal((await ws.user('task', 'start', 'T-02')).code, 0);
});

test('the session that claimed a task is linked to it for certain, and no other is guessed into it', async () => {
  const ws = workspace();
  await ws.user('plan', 'new', 'Cuotas', '--task', 'Uno');
  session(ws, 'sess-1', 'working');
  session(ws, 'sess-2', 'working');
  await ws.as('sess-1')('plan', 'next', '--claim');
  const sessions = (await ws.user('sessions', '--json')).json();
  assert.deepEqual(sessions.map((each) => [each.sessionId, each.task, each.link]).sort(), [['sess-1', 'T-01', 'claim'], ['sess-2', null, null]]);
  assert.equal(linkSession({ tool: 'claude', sessionId: 'x' }, []), null);
});

test('drop, undrop, snooze and pin work on them, and a folder that is no repo can hold one', async () => {
  const ws = workspace({ git: false });
  await ws.user('plan', 'new', 'Notas', '--task', 'Una');
  await ws.user('task', 'block', 'T-01', 'Falta la clave');
  assert.equal((await ws.user('waiting')).code, 0);
  assert.equal((await ws.user('snooze', 'acme-shop/notas:T-01', 'change')).code, 0);
  assert.equal((await ws.user('waiting')).code, 3);
  await ws.user('task', 'reopen', 'T-01');
  await ws.user('task', 'block', 'T-01', 'Falta otra');
  assert.equal((await ws.user('waiting')).code, 0, 'the change woke it');
  await ws.user('pin', 'acme-shop/notas');
  assert.equal((await ws.user('waiting', '--focus')).code, 0);
  await ws.user('drop', 'acme-shop/notas', '--reason', 'No va');
  assert.equal((await ws.user('waiting')).code, 3);
  assert.equal((await ws.user('undrop', 'acme-shop/notas')).code, 0);
  assert.equal((await ws.user('reindex')).code, 0);
  assert.equal((await ws.user('plan', 'list')).code, 0, 'a reindex leaves them alone');
});

test('the export reads as a roadmap file', async () => {
  const ws = workspace();
  await ws.user('plan', 'new', 'Cuotas | y más', '--task', 'Uno | dos', '--task', 'Tres');
  const { out } = await ws.user('plan', 'export');
  const parsed = parseRoadmap(out);
  assert.equal(parsed.error, null);
  assert.deepEqual(parsed.tasks.map((each) => [each.id ?? each.tid, each.status]), [['T-01', 'todo'], ['T-02', 'todo']]);
});

test('what a call gets wrong exits 2 and changes nothing', async () => {
  const ws = workspace();
  await ws.user('plan', 'new', 'Cuotas', '--task', 'Uno');
  for (const argv of [['plan'], ['plan', 'nope'], ['plan', 'new'], ['plan', 'new', 'x'.repeat(201)], ['task', 'note', 'T-01'], ['task', 'add'],
    ['task', 'edit', 'T-01'], ['task', 'ask', 'T-01', 'x', '--wait', 'soon'], ['task', 'done', 'T-01', '--pr', 'javascript:alert(1)'], ['plan', 'autopilot', 'maybe']]) {
    assert.equal((await ws.user(...argv)).code, 2, argv.join(' '));
  }
  assert.equal((await ws.user('task', 'note', 'T-09', 'x')).code, 1);
  const db = await openIndex(ws.home);
  const [roadmap] = loadRoadmaps(db, loadConfig(ws.home));
  db.close();
  assert.deepEqual([roadmap.tasks.length, roadmap.tasks[0].status], [1, 'todo']);
});

// `fdeck mcp` runs every command in one process, and Windows deletes no open file.
test('a command leaves the index closed, also when it fails', { skip: process.platform !== 'linux' && 'reads /proc' }, async () => {
  const ws = workspace();
  const open = () => fs.readdirSync('/proc/self/fd').filter((fd) => {
    try { return fs.readlinkSync(`/proc/self/fd/${fd}`).startsWith(ws.home); } catch { return false; }
  });
  await ws.user('plan', 'new', 'Cuotas', '--task', 'Uno');
  for (const argv of [['reindex'], ['roadmaps'], ['waiting'], ['task', 'note', 'T-09', 'x'], ['show', 'nope'], ['page']]) await ws.user(...argv);
  assert.deepEqual(open(), []);
});
