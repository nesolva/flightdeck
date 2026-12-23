// Opening a session in the Claude app. The runner is always a fake: no test runs `open`.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { openCommand } from '../src/platform/open.mjs';
import { main } from '../src/cli/_main.mjs';
import { createDaemon } from '../src/daemon/daemon.mjs';
import { canOpen } from '../src/server/open-session.mjs';

const temps = [];
const daemons = [];
after(async () => {
  await Promise.all(daemons.map((daemon) => daemon.stop()));
  temps.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true }));
});

const write = (file, content) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content));
};

const link = (name) => openCommand(`claude://claude.ai/epitaxy/${name}`);
const iso = (minutesAgo) => new Date(Date.now() - minutesAgo * 60_000).toISOString();

// One repo, `acme-api`, with one roadmap, served by a daemon whose runner records its calls and answers `result`.
async function serving(rows = [['T-01', 'blocked']]) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fdeck-')));
  temps.push(base);
  const root = path.join(base, 'projects');
  const repo = path.join(root, 'acme-api');
  write(path.join(repo, '.git', 'config'), '[remote "origin"]\n\turl = https://github.com/acme/acme-api.git\n');
  write(path.join(repo, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  write(path.join(repo, 'docs', 'plan', 'ROADMAP.md'),
    '# Checkout: roadmap\n\n## Phases and tasks\n| Task | Repo | Status | PR |\n|---|---|---|---|\n' +
    rows.map(([id, status]) => `| [${id}](tasks/${id}.md) Work ${id} | acme-api | ${status} | |\n`).join('') +
    '\n## Open questions\n- Which region first?\n');
  const home = path.join(base, 'home');
  write(path.join(home, 'config.json'), { roots: [root] });
  const desktop = path.join(base, 'desktop');
  const env = { FLIGHTDECK_HOME: home, FLIGHTDECK_DESKTOP_SESSIONS: desktop, PATH: path.join(base, 'bin') };
  const fdeck = async (...argv) => {
    let out = '';
    await main(argv, { env, cwd: root, stdout: { write: (t) => (out += t) }, stderr: { write() {} } });
    return out;
  };
  await fdeck('reindex');
  const ws = { base, repo, home, desktop, fdeck, calls: [], result: { code: 0 } };
  const daemon = createDaemon({
    env, notify: async () => {},
    openSession: async (...call) => (ws.calls.push(call), ws.result),
  });
  daemons.push(daemon);
  assert.equal((await daemon.open()).ok, true);
  ws.server = await daemon.serve({ isOwnPeer: async () => true });

  // A session as the hook leaves it: waiting and asking nothing unless told otherwise.
  ws.session = (id, over = {}) => {
    const { tool = 'claude', since = iso(1), ...rest } = over;
    write(path.join(home, 'sessions', `${tool}-${id}.json`), {
      tool, sessionId: id, state: 'waiting', reason: 'idle', pending: false, since, lastEvent: since, cwd: base,
      title: null, ...rest,
    });
  };
  // A session of one task, with its desktop record unless `record` is null.
  ws.worker = (id, task, { record = `local_${id}`, archived = false, ...over } = {}) => {
    ws.session(id, { cwd: repo, title: task && `${task} Work`, ...over });
    if (record) write(path.join(desktop, 'a', `${record}.json`), { cliSessionId: id, isArchived: archived });
  };
  const call = (method, target, body) => new Promise((resolve, reject) => {
    const { port, token } = ws.server;
    const req = http.request({
      host: '127.0.0.1', port, method, path: target, agent: false,
      headers: { origin: `http://127.0.0.1:${port}`, 'x-flightdeck-token': token, 'content-type': 'application/json' },
    }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => (text += chunk));
      res.on('end', () => resolve({ status: res.statusCode, text, json: JSON.parse(text) }));
    });
    req.on('error', reject);
    req.end(body && JSON.stringify(body));
  });
  ws.get = (target) => call('GET', target);
  ws.open = (id) => call('POST', '/api/open', { id });
  ws.post = (body) => call('POST', '/api/open', body);
  ws.board = async () => (await ws.get('/api/board')).json;
  // The one roadmap and its tasks' ids, read again from disk first.
  ws.roadmap = async () => {
    await ws.open('claude:nobody');
    const [card] = (await ws.board()).cards;
    const view = (await ws.get(`/api/roadmaps/${card.id}`)).json;
    return { ...view, task: (tid) => view.tasks.find((t) => t.tid === tid) };
  };
  return ws;
}

test('opens only a Claude session whose desktop record is in use and carries a valid id', async () => {
  const ws = await serving();
  const longest = `local_${'a'.repeat(64)}`;
  ws.worker('underscore', null, { record: 'local_acme_1' });
  ws.worker('too-long', null, { record: `${longest}a` });
  ws.worker('no-record', null, { record: null });
  ws.worker('archived', 'T-01', { record: 'local_acme-gone', archived: true });
  for (const id of ['underscore', 'too-long', 'no-record', 'archived']) {
    assert.equal((await ws.open(`claude:${id}`)).status, 409, id);
  }
  // A task whose only session is archived has none.
  const roadmap = await ws.roadmap();
  assert.equal(roadmap.task('T-01').openable, false);
  assert.equal((await ws.open(roadmap.task('T-01').id)).status, 409);
  assert.equal((await ws.open('claude:never-seen')).status, 404);
  assert.deepEqual(ws.calls, []);

  ws.worker('longest', null, { record: longest });
  assert.equal((await ws.open('claude:longest')).status, 200);
  assert.deepEqual(ws.calls, [link(longest)]);

  // No file name can hold a slash, so the check that stands before the link is asked directly.
  const session = (desktopId, tool = 'claude') => ({ tool, desktopId });
  assert.equal(canOpen(session('local_acme-1')), true);
  for (const bad of ['local_a/b', 'local_a/../b', 'local_a?x=1', 'local_a\n', 'local_', 'xlocal_a', null, undefined]) {
    assert.equal(canOpen(session(bad)), false, String(bad));
  }
  assert.equal(canOpen(session('local_acme-1', 'cursor')), false);
});

test('the runner gets the link alone, in an argument array, and nothing a request carries goes into it', async () => {
  const ws = await serving();
  ws.worker('acme-1', 'T-01');
  const good = await ws.post({ id: 'claude:acme-1', url: 'https://evil.example/', desktopId: 'local_other' });
  assert.deepEqual([good.status, good.json], [200, { ok: true, id: 'claude:acme-1' }]);
  assert.deepEqual(ws.calls, [link('local_acme-1')]);

  const url = 'claude://claude.ai/epitaxy/local_acme-1';
  for (const id of [url, 'https://evil.example/', 'local_acme-1', 'claude:local_acme-1']) {
    const answer = await ws.open(id);
    assert.equal(answer.status, 404, id);
    assert.ok(!answer.text.includes('local_'), id);
  }
  for (const body of [{}, { id: 7 }, { id: null }, { id: ['claude:acme-1'] }, { url }]) {
    assert.equal((await ws.post(body)).status, 400, JSON.stringify(body));
  }
  assert.equal((await ws.open((await ws.board()).cards[0].id)).status, 400);
  assert.equal(ws.calls.length, 1);
});

test('which session a task opens: a live one, else the one that ended last, never a probable one or Cursor\'s', async () => {
  const ws = await serving([['T-01', 'blocked'], ['T-02', 'in progress'], ['T-03', 'blocked'], ['T-04', 'blocked']]);
  ws.worker('older', 'T-01', { state: 'ended', since: iso(30) });
  ws.worker('newer', 'T-01', { state: 'ended', since: iso(20) });
  ws.worker('newest-archived', 'T-01', { state: 'ended', since: iso(10), archived: true });
  ws.worker('live', 'T-01', { since: iso(40) });
  // In the main checkout with one task in progress and no other clue: probably T-02's.
  ws.worker('guess', null);
  ws.session('cursor-live', { tool: 'cursor', cwd: ws.repo, title: 'T-03 Work' });
  ws.session('cursor-also', { tool: 'cursor', cwd: ws.repo, title: 'T-04 Work' });
  ws.worker('claude-ended', 'T-04', { state: 'ended' });

  let roadmap = await ws.roadmap();
  const opens = async (tid) => {
    ws.calls.length = 0;
    const { status } = await ws.open(roadmap.task(tid).id);
    return [status, ...ws.calls.map(([, [url]]) => url.split('/').pop())];
  };
  assert.deepEqual(await opens('T-01'), [200, 'local_live']);
  assert.deepEqual(await opens('T-02'), [409]);
  assert.deepEqual(await opens('T-03'), [409]);
  assert.deepEqual(await opens('T-04'), [200, 'local_claude-ended']);
  assert.deepEqual(roadmap.tasks.map((t) => t.openable), [true, false, false, true]);
  // The guess is still a session of its own, asked for by its own id.
  assert.equal((await ws.open('claude:guess')).status, 200);

  ws.worker('live', 'T-01', { state: 'ended', since: iso(25) });
  roadmap = await ws.roadmap();
  assert.deepEqual(await opens('T-01'), [200, 'local_newer']);
});

test('the desktop id stays inside: the app and the CLI are told only whether something is openable', async () => {
  const ws = await serving([['T-01', 'blocked'], ['T-02', 'blocked']]);
  ws.worker('acme-1', 'T-01', { reason: 'asked' });
  ws.session('no-record', { reason: 'asked' });
  const board = await ws.board();
  const flags = Object.fromEntries(board.needsYou.map((item) => [item.session ?? `${item.kind} ${item.id ?? ''}`, item.openable]));
  assert.deepEqual(flags, {
    'claude:acme-1': true, 'claude:no-record': false, 'task T-01': true, 'task T-02': false,
  });
  const roadmap = await ws.roadmap();
  assert.deepEqual(roadmap.tasks.map((t) => t.openable), [true, false]);
  const task = `/api/tasks/${roadmap.task('T-01').id}`;
  assert.equal((await ws.get(task)).json.openable, true);

  // The event stream, for a session that appears while it is read.
  let events = '';
  const stream = http.get({ host: '127.0.0.1', port: ws.server.port, path: '/api/events', agent: false }, (res) => {
    res.setEncoding('utf8');
    res.on('data', (chunk) => (events += chunk));
  });
  await new Promise((resolve) => stream.once('response', (res) => res.once('data', resolve)));
  ws.worker('acme-2', 'T-02');
  assert.equal((await ws.open('claude:acme-2')).status, 200);
  for (let waited = 0; !events.includes('claude:acme-2') && waited < 2000; waited += 20) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  stream.destroy();
  assert.match(events, /event: session\ndata: .*claude:acme-2/);

  const answers = {
    events,
    sessions: await ws.fdeck('sessions', '--all', '--json'),
    show: await ws.fdeck('show', `${roadmap.ref}:T-01`, '--json'),
    showRoadmap: await ws.fdeck('show', roadmap.ref, '--json'),
  };
  for (const target of ['/api/board', `/api/roadmaps/${roadmap.id}`, task, '/api/repos/acme-api']) {
    const answer = await ws.get(target);
    assert.equal(answer.status, 200, target);
    answers[target] = answer.text;
  }
  assert.match(answers.sessions, /"sessionId":"acme-1"/);
  assert.match(answers.show, /"sessionId":"acme-1"/);
  for (const [name, text] of Object.entries(answers)) assert.doesNotMatch(text, /desktopId|local_/, name);
});

test('when open fails the answer is 502 and the board stays as it was; with no records folder nothing is openable', async () => {
  const ws = await serving();
  ws.worker('acme-1', 'T-01');
  const before = await ws.board();
  assert.equal(before.needsYou[0].openable, true);
  for (const code of [1, null]) {
    ws.result = { code, stdout: '', stderr: 'cannot open claude://claude.ai/epitaxy/local_acme-1' };
    const answer = await ws.open('claude:acme-1');
    assert.equal(answer.status, 502, String(code));
    assert.doesNotMatch(answer.text, /local_|claude:/);
  }
  assert.deepEqual(await ws.board(), before);
  const log = fs.readFileSync(path.join(ws.home, 'flightdeck.log'), 'utf8');
  assert.match(log, /server: open failed \(1\)/);
  assert.doesNotMatch(log, /local_|epitaxy/);

  fs.rmSync(ws.desktop, { recursive: true });
  ws.calls.length = 0;
  assert.equal((await ws.open('claude:acme-1')).status, 409);
  const { needsYou, version } = await ws.board();
  assert.equal(needsYou[0].openable, false);
  assert.ok(version > before.version);
  assert.deepEqual(ws.calls, []);
});
