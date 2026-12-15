// Dropping a roadmap: it leaves the waiting lists from Flightdeck's own state, and no project file is written.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { main } from '../src/cli/_main.mjs';
import { createDaemon } from '../src/daemon/daemon.mjs';

const mac = process.platform === 'darwin';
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

// Two roadmaps in one repo, each with one blocked row, so each one waits on the user.
async function workspace() {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fdeck-')));
  temps.push(base);
  const root = path.join(base, 'projects');
  const repo = path.join(root, 'acme-api');
  write(path.join(repo, '.git', 'config'), '[remote "origin"]\n\turl = https://github.com/acme/acme-api.git\n');
  write(path.join(repo, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  for (const slug of ['checkout', 'old-idea']) {
    write(path.join(repo, 'docs', 'features', slug, 'ROADMAP.md'),
      `# ${slug}: roadmap\n\n## Phases and tasks\n| Task | Repo | Status | PR |\n|---|---|---|---|\n| [T-01](tasks/T-01.md) Work | acme-api | blocked | |\n`);
  }
  const home = path.join(base, 'home');
  write(path.join(home, 'config.json'), { roots: [root] });
  const env = { FLIGHTDECK_HOME: home, FLIGHTDECK_DESKTOP_SESSIONS: path.join(base, 'desktop'), PATH: temps.at(-1) };
  const fdeck = async (...argv) => {
    let out = '';
    let err = '';
    const code = await main(argv, { env, cwd: root, stdout: { write: (t) => (out += t) }, stderr: { write: (t) => (err += t) } });
    return { code, out, err, lines: out.split('\n').filter(Boolean) };
  };
  assert.equal((await fdeck('reindex')).code, 0);
  const waiting = async () => (await fdeck('waiting', '--json')).lines.map(JSON.parse).map((item) => item.ref);
  return { base, repo, home, env, fdeck, waiting, roadmapFile: (slug) => path.join(repo, 'docs', 'features', slug, 'ROADMAP.md') };
}

test('a dropped roadmap leaves waiting and the counts, keeps its reason in show, survives a reindex, and undrop brings it back', async () => {
  const ws = await workspace();
  assert.deepEqual((await ws.waiting()).sort(), ['acme-api/checkout', 'acme-api/old-idea']);
  const before = fs.readFileSync(ws.roadmapFile('old-idea'), 'utf8');

  const dropped = await ws.fdeck('drop', 'acme-api/old-idea', '--reason', 'superseded by checkout', '--json');
  assert.equal(dropped.code, 0);
  assert.deepEqual(JSON.parse(dropped.out), { type: 'drop', ref: 'acme-api/old-idea', reason: 'superseded by checkout', at: JSON.parse(dropped.out).at });
  assert.deepEqual(await ws.waiting(), ['acme-api/checkout']);
  // Nothing in the project changed.
  assert.equal(fs.readFileSync(ws.roadmapFile('old-idea'), 'utf8'), before);

  const board = (await ws.fdeck('roadmaps', '--json')).lines.map(JSON.parse);
  assert.equal(board.find((r) => r.ref === 'acme-api/old-idea').state, 'replaced');
  assert.equal(board.find((r) => r.ref === 'acme-api/checkout').state, 'needs you');

  // show still finds it, with why and when.
  const shown = await ws.fdeck('show', 'old-idea');
  assert.match(shown.out, /^dropped \d{4}-\d\d-\d\d: superseded by checkout$/m);
  const json = JSON.parse((await ws.fdeck('show', 'old-idea', '--json')).lines[0]);
  assert.equal(json.state, 'replaced');
  assert.equal(json.dropped.reason, 'superseded by checkout');
  assert.equal(JSON.parse((await ws.fdeck('show', 'checkout', '--json')).lines[0]).dropped, null);

  // A reindex (the file moved) rebuilds the roadmap rows; the drop is not among them.
  fs.utimesSync(ws.roadmapFile('old-idea'), new Date(), new Date(Date.now() + 60_000));
  assert.equal((await ws.fdeck('reindex')).code, 0);
  assert.deepEqual(await ws.waiting(), ['acme-api/checkout']);

  const undone = await ws.fdeck('undrop', 'acme-api/old-idea');
  assert.equal(undone.code, 0);
  assert.deepEqual((await ws.waiting()).sort(), ['acme-api/checkout', 'acme-api/old-idea']);
  assert.equal((await ws.fdeck('undrop', 'acme-api/old-idea')).code, 1);
});

test('drop takes a roadmap, not a task, and says when nothing matches', async () => {
  const ws = await workspace();
  assert.equal((await ws.fdeck('drop', 'acme-api/checkout:T-01')).code, 2);
  assert.equal((await ws.fdeck('drop', 'no-such-roadmap')).code, 1);
  assert.equal((await ws.fdeck('drop')).code, 2);
  assert.deepEqual((await ws.waiting()).sort(), ['acme-api/checkout', 'acme-api/old-idea']);
});

// `node:http`, not `fetch`: the page's own credentials are sent as written.
function post(server, target, body) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1', port: server.port, method: 'POST', path: target, agent: false,
      headers: { host: `127.0.0.1:${server.port}`, origin: `http://127.0.0.1:${server.port}`, 'x-flightdeck-token': server.token,
        'content-type': 'application/json' },
    }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => (text += chunk));
      res.on('end', () => resolve({ status: res.statusCode, json: text ? JSON.parse(text) : null }));
    });
    req.on('error', reject);
    req.end(JSON.stringify(body));
  });
}

const getBoard = async (server) => (await fetch(`http://127.0.0.1:${server.port}/api/board`)).json();

test('the app drops a roadmap and takes it back: its rows leave Te esperan, and only a roadmap can be dropped', async () => {
  const ws = await workspace();
  const daemon = createDaemon({ env: ws.env, notify: async () => {}, openSession: async () => ({ code: 0 }) });
  daemons.push(daemon);
  assert.equal((await daemon.open()).ok, true);
  const server = await daemon.serve(mac ? {} : { isOwnPeer: async () => true });

  const first = await getBoard(server);
  assert.equal(first.needsYou.length, 2);
  const target = first.cards.find((card) => card.ref === 'acme-api/old-idea');
  const task = first.needsYou.find((item) => item.ref === 'acme-api/old-idea');

  assert.equal((await post(server, '/api/drop', { id: task.task, dropped: true })).status, 404);
  assert.equal((await post(server, '/api/drop', { id: 'nope', dropped: true })).status, 404);
  assert.equal((await post(server, '/api/drop', { id: target.id })).status, 400);
  assert.equal((await post(server, '/api/drop', { id: target.id, dropped: true })).status, 200);

  const after = await getBoard(server);
  assert.deepEqual(after.needsYou.map((item) => item.ref), ['acme-api/checkout']);
  assert.equal(after.cards.find((card) => card.id === target.id).state, 'replaced');
  assert.ok(after.cards.find((card) => card.id === target.id).dropped.at);
  // The same state the CLI reads.
  assert.deepEqual(await ws.waiting(), ['acme-api/checkout']);

  assert.equal((await post(server, '/api/drop', { id: target.id, dropped: false })).status, 200);
  assert.equal((await getBoard(server)).needsYou.length, 2);
});
