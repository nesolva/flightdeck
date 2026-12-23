// Starting the next step in a new Claude session. The runner is always a fake: no test runs `open`.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { openCommand } from '../src/platform/open.mjs';
import { main } from '../src/cli/_main.mjs';
import { createDaemon } from '../src/daemon/daemon.mjs';
import { shipLink } from '../src/server/ship.mjs';

const temps = [];
const daemons = [];
after(async () => {
  await Promise.all(daemons.map((daemon) => daemon.stop()));
  temps.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true }));
});

const write = (file, content) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
};

const plan = (rows, header = 'Plan: local · docs/plan') => [
  '# Checkout: roadmap', header, '## Phases and tasks', '| Task | Depends on | Status | PR |', '|---|---|---|---|', ...rows, '',
].join('\n');

// `acme-api` under the roots, with a roadmap at `where` (inside the repo, or in a linked worktree of it, with or without
// the main checkout indexed), served by a daemon whose runner records its calls and answers `ws.result`.
async function serving({ rows = ['| T-01 Seed | | todo | |'], header, where = 'main', folder = 'docs/plan & notes' } = {}) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fdeck-ship-')));
  temps.push(base);
  const root = path.join(base, 'projects');
  const common = where === 'orphan' ? path.join(base, 'store', 'acme-api.git') : path.join(root, 'acme-api', '.git');
  write(path.join(common, 'config'), '[remote "origin"]\n\turl = https://github.com/acme/acme-api.git\n');
  write(path.join(common, 'HEAD'), 'ref: refs/heads/main\n');
  let checkout = path.join(root, 'acme-api');
  if (where !== 'main') {
    // A linked worktree: its `.git` is a file that points into the common git directory.
    checkout = path.join(root, 'acme-api-wt');
    write(path.join(common, 'worktrees', 'wt', 'commondir'), '../..\n');
    write(path.join(checkout, '.git'), `gitdir: ${path.join(common, 'worktrees', 'wt')}\n`);
  }
  const roadmapFile = path.join(checkout, folder, 'ROADMAP.md');
  write(roadmapFile, plan(rows, header));
  const home = path.join(base, 'home');
  write(path.join(home, 'config.json'), JSON.stringify({ roots: [root] }));
  const env = { FLIGHTDECK_HOME: home, FLIGHTDECK_DESKTOP_SESSIONS: path.join(base, 'desktop'), PATH: path.join(base, 'bin') };
  await main(['reindex'], { env, cwd: root, stdout: { write() {} }, stderr: { write() {} } });

  const ws = { base, home, checkout: path.join(root, 'acme-api'), roadmapFile, calls: [], result: { code: 0 } };
  const daemon = createDaemon({ env, notify: async () => {}, openSession: async (...call) => (ws.calls.push(call), ws.result) });
  daemons.push(daemon);
  assert.equal((await daemon.open()).ok, true);
  const server = await daemon.serve({ isOwnPeer: async () => true });
  const call = (method, target, body, headers = {}) => new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1', port: server.port, method, path: target, agent: false,
      headers: { origin: `http://127.0.0.1:${server.port}`, 'x-flightdeck-token': server.token, 'content-type': 'application/json', ...headers },
    }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => (text += chunk));
      res.on('end', () => resolve({ status: res.statusCode, text, json: text ? JSON.parse(text) : null }));
    });
    req.on('error', reject);
    req.end(body && JSON.stringify(body));
  });
  ws.board = async () => (await call('GET', '/api/board')).json;
  ws.card = async () => (await ws.board()).cards[0];
  ws.post = (body) => call('POST', '/api/ship', body);
  ws.id = async () => (await ws.card()).id;
  ws.server = server;
  ws.log = () => { try { return fs.readFileSync(path.join(home, 'flightdeck.log'), 'utf8'); } catch { return ''; } };
  return ws;
}

// What the runner got: the program, and the one link split into its parts.
const parts = ([program, args]) => {
  assert.equal(args.length, 1);
  const url = new URL(args[0]);
  return { program, scheme: url.protocol, q: url.searchParams.get('q'), folder: url.searchParams.get('folder'), keys: [...url.searchParams.keys()], raw: args[0] };
};

test('ship: the runner gets the system\'s opener and one link whose command and folder come from the index, a path with a space and an & whole', async () => {
  const ws = await serving();
  const id = await ws.id();
  assert.deepEqual((await ws.card()).next, { step: 'dispatch', tasks: ['T-01'], why: null });
  const answer = await ws.post({ roadmap: id, step: 'dispatch' });
  assert.deepEqual([answer.status, answer.json], [200, { ok: true, step: 'dispatch' }]);
  assert.equal(ws.calls.length, 1);
  const got = parts(ws.calls[0]);
  assert.deepEqual([got.program, got.scheme, got.keys], [openCommand('x')[0], 'claude:', ['q', 'folder']]);
  assert.equal(got.q, `/gutix:ship dispatch ${ws.roadmapFile}`);
  assert.ok(got.q.includes('docs/plan & notes/ROADMAP.md'));
  assert.equal(got.folder, ws.checkout);
  assert.equal(got.raw, shipLink(got.q, ws.checkout));
  assert.ok(!got.raw.includes(' ') && !/&notes/.test(got.raw));

  // Nothing the request carries goes in: the same argv, whatever else the body says.
  const extra = await ws.post({
    roadmap: id, step: 'dispatch', command: 'rm -rf /', path: '/tmp/other', folder: '/tmp', q: 'x', url: 'https://evil.example/',
  });
  assert.equal(extra.status, 200);
  assert.deepEqual(ws.calls[1], ws.calls[0]);
  // Not idempotent: two requests are two sessions. The button of the app is what prevents it.
  assert.equal(ws.calls.length, 2);
});

test('ship: 400 for a body of another shape, 404 for an id the board does not have, and nothing opens', async () => {
  const ws = await serving();
  const id = await ws.id();
  for (const body of [{}, { roadmap: id }, { step: 'dispatch' }, { roadmap: 7, step: 'dispatch' }, { roadmap: id, step: null },
    { roadmap: [id], step: 'dispatch' }, { roadmap: id, step: ['dispatch'] }]) {
    assert.equal((await ws.post(body)).status, 400, JSON.stringify(body));
  }
  // A path, an address, a task or a session is not a roadmap id.
  for (const unknown of ['', 'nope', ws.roadmapFile, 'claude://code/new', `${id}.T-01`, 'claude:abc']) {
    const answer = await ws.post({ roadmap: unknown, step: 'dispatch' });
    assert.equal(answer.status, 404, unknown);
    assert.ok(!answer.text.includes(ws.base));
  }
  assert.deepEqual(ws.calls, []);
});

test('ship: 409 and nothing opens when the step asked is not the current one, when the plan is not local, or when there is no step', async () => {
  const ws = await serving();
  const id = await ws.id();
  for (const step of ['integrate', 'release', 'Dispatch', '', 'dispatch ']) {
    assert.equal((await ws.post({ roadmap: id, step })).status, 409, step);
  }
  assert.deepEqual(ws.calls, []);

  const shared = await serving({ header: 'Plan: docs/plan (in git)' });
  assert.deepEqual((await shared.card()).next, { step: null, tasks: [], why: 'plan-not-local' });
  for (const step of ['dispatch', 'integrate', 'release', null]) {
    assert.equal((await shared.post({ roadmap: await shared.id(), step })).status, step === null ? 400 : 409, String(step));
  }
  assert.deepEqual(shared.calls, []);

  // A row with nothing to start: the roadmap has no step at all.
  const idle = await serving({ rows: ['| T-01 Seed | | blocked | |'] });
  assert.equal((await idle.post({ roadmap: await idle.id(), step: 'dispatch' })).status, 409);
  assert.deepEqual(idle.calls, []);
});

test('ship: 409 and nothing opens when the main checkout does not hold the roadmap, or is not known', async () => {
  // The plan lives in a linked worktree: the main checkout is indexed but the roadmap is not inside it.
  const linked = await serving({ where: 'linked' });
  assert.equal((await linked.card()).next?.step, 'dispatch');
  assert.equal((await linked.post({ roadmap: await linked.id(), step: 'dispatch' })).status, 409);
  assert.deepEqual(linked.calls, []);

  // Only the worktree is indexed: no main checkout is known for the repo.
  const orphan = await serving({ where: 'orphan' });
  assert.equal((await orphan.card()).next?.step, 'dispatch');
  const answer = await orphan.post({ roadmap: await orphan.id(), step: 'dispatch' });
  assert.equal(answer.status, 409);
  assert.ok(!answer.text.includes(orphan.base));
  assert.deepEqual(orphan.calls, []);
});

test('ship: an open that fails is a 502 with the board as it was, and the log holds the id, the step and the code but never the link', async () => {
  const ws = await serving();
  const id = await ws.id();
  const before = await ws.board();
  ws.result = { code: 1 };
  const answer = await ws.post({ roadmap: id, step: 'dispatch' });
  assert.equal(answer.status, 502);
  assert.ok(!answer.text.includes('claude://'));
  assert.deepEqual(await ws.board(), before);
  ws.result = { code: null };
  assert.equal((await ws.post({ roadmap: id, step: 'dispatch' })).status, 502);

  ws.result = { code: 0 };
  assert.equal((await ws.post({ roadmap: id, step: 'dispatch' })).status, 200);
  const log = ws.log();
  assert.match(log, new RegExp(`ship ${id} dispatch failed \\(1\\)`));
  assert.match(log, new RegExp(`ship ${id} dispatch opened`));
  for (const secret of [ws.base, 'claude://', '/gutix:ship', encodeURIComponent('/gutix:ship')]) assert.ok(!log.includes(secret), secret);
});

test('ship: a write like any other: without the token it is refused before the body is read, and a GET is not a route', async () => {
  const ws = await serving();
  const id = await ws.id();
  const bare = await new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1', port: ws.server.port, method: 'POST', path: '/api/ship', agent: false,
      headers: { origin: `http://127.0.0.1:${ws.server.port}`, 'content-type': 'application/json' },
    }, (res) => {
      res.resume();
      res.on('end', () => resolve(res.statusCode));
    });
    req.on('error', reject);
    req.end(JSON.stringify({ roadmap: id, step: 'dispatch' }));
  });
  assert.ok([401, 403].includes(bare), String(bare));
  assert.equal(ws.calls.length, 0);
  const get = await new Promise((resolve, reject) => {
    http.get({
      host: '127.0.0.1', port: ws.server.port, path: '/api/ship', agent: false,
      headers: { origin: `http://127.0.0.1:${ws.server.port}`, 'x-flightdeck-token': ws.server.token },
    }, (res) => {
      res.resume();
      res.on('end', () => resolve(res.statusCode));
    }).on('error', reject);
  });
  assert.equal(get, 405);
});
