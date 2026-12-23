import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { main } from '../src/cli/_main.mjs';
import { appUrl, ensureServer, startDaemon } from '../src/cli/app.mjs';
import { createDaemon } from '../src/daemon/daemon.mjs';
import { openIndex } from '../src/index/db.mjs';
import { listPins, listSnoozes } from '../src/index/snoozes.mjs';
import { plistPath, plistText } from '../src/daemon/launchd.mjs';
import { createPeerCheck } from '../src/server/peer.mjs';


const temps = [];
const daemons = [];
after(async () => {
  await Promise.all(daemons.map((daemon) => daemon.stop()));
  temps.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true }));
});

function tempDir() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fdeck-')));
  temps.push(dir);
  return dir;
}

const write = (file, content) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content));
};

// One repo, `acme-api`, with one roadmap whose T-01 is blocked, indexed. `gh` is only there when a script is given.
async function workspace({ gh } = {}) {
  const base = tempDir();
  const root = path.join(base, 'projects');
  const repo = path.join(root, 'acme-api');
  write(path.join(repo, '.git', 'config'), '[remote "origin"]\n\turl = https://github.com/acme/acme-api.git\n');
  write(path.join(repo, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  write(path.join(repo, 'docs', 'plan', 'ROADMAP.md'),
    '# Checkout: roadmap\n\n## Phases and tasks\n| Task | Repo | Status | PR |\n|---|---|---|---|\n' +
    '| [T-01](tasks/T-01.md) Work | acme-api | blocked | |\n');
  const home = path.join(base, 'home');
  write(path.join(home, 'config.json'), { roots: [root] });
  const bin = tempDir();
  if (gh) {
    write(path.join(bin, 'gh'), gh);
    fs.chmodSync(path.join(bin, 'gh'), 0o755);
  }
  const env = { FLIGHTDECK_HOME: home, FLIGHTDECK_DESKTOP_SESSIONS: path.join(base, 'desktop'), PATH: bin };
  assert.equal(await main(['reindex'], { env, cwd: root, stdout: { write() {} }, stderr: { write() {} } }), 0);
  // What the server asked to run to open a session: no test here runs `open`.
  return { base, repo, home, env, opened: [] };
}

// A session of T-01 that asks nothing, with its desktop record: one the app could open.
function openable(ws) {
  const since = new Date().toISOString();
  write(path.join(ws.home, 'sessions', 'claude-acme-open.json'), {
    tool: 'claude', sessionId: 'acme-open', state: 'waiting', reason: 'idle', pending: false, since, lastEvent: since,
    cwd: ws.repo, title: 'T-01 Work',
  });
  write(path.join(ws.env.FLIGHTDECK_DESKTOP_SESSIONS, 'a', 'local_acme-open.json'), { cliSessionId: 'acme-open' });
  return { id: 'claude:acme-open' };
}

// A real daemon serving, not ticking. On macOS the real same-user check runs, so every 200 here passed it.
async function serving(ws, options = {}) {
  const openSession = async (...call) => (ws.opened.push(call), { code: 0 });
  const daemon = createDaemon({ env: ws.env, notify: async () => {}, openSession });
  daemons.push(daemon);
  assert.equal((await daemon.open()).ok, true);
  const server = await daemon.serve(options);
  return { daemon, server };
}

// `node:http`, not `fetch`: Host and Origin have to be forged, and the path sent as written.
function request(port, { method = 'GET', target = '/', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1', port, method, path: target, agent: false,
      headers: { host: `127.0.0.1:${port}`, ...headers },
    }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => (text += chunk));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text }));
    });
    req.on('error', reject);
    req.end(body === undefined ? undefined : JSON.stringify(body));
  });
}

const good = ({ port, token }) => ({
  origin: `http://127.0.0.1:${port}`, 'x-flightdeck-token': token, 'content-type': 'application/json',
});

// The three routes of a question. Sent with anything but the right credentials, none of them may register or answer one.
const ASKING = 'claude:acme-asked';
const askRoutes = (question = { question: 'Which store?', options: [{ label: 'Acme' }, { label: 'Globex' }] }) => [
  ['/api/ask', { session: ASKING, questions: [question] }],
  ['/api/question', { id: ASKING }],
  ['/api/answer', { ask: 'x', answers: [{ options: [0] }] }],
];

// Nothing was registered under ASKING: a credentialed read finds no question, and the board marks none.
async function noQuestionWaits(server) {
  const asked = await request(server.port, { method: 'POST', target: '/api/question', headers: good(server), body: { id: ASKING } });
  assert.equal(asked.status, 404);
  assert.ok(!(await read(server, '/api/board')).includes('"answerable":true'));
}

// A show sent as the page would is the first and only one the app's stream has had: nothing refused got through.
async function onlyShows(server, app) {
  const answer = await request(server.port, { method: 'POST', target: '/api/show', headers: good(server), body: { task: 'last' } });
  assert.equal(answer.status, 200);
  const text = await app.until(/"task":"last"/, 3000);
  assert.equal(text.match(/event: show/g).length, 1);
  app.close();
}

const taskId = async (server) => JSON.parse((await request(server.port, { target: '/api/board' })).text).needsYou[0].task;

const stored = async (ws) => {
  const db = await openIndex(ws.home);
  const found = { snoozes: listSnoozes(db).length, pins: listPins(db).length };
  db.close();
  return found;
};

const cli = async (ws, ...argv) => {
  let out = '';
  const code = await main(argv, { env: ws.env, cwd: ws.repo, stdout: { write: (t) => (out += t) }, stderr: { write() {} } });
  return { code, out };
};
const read = async (server, target) => (await request(server.port, { target })).text;

const roadmapOf = (rows, questions) =>
  '# Plan: roadmap\n\n## Phases and tasks\n| Task | Repo | Status | PR |\n|---|---|---|---|\n' +
  `${rows.join('\n')}\n\n## Open questions\n${questions.map((q) => `- ${q}`).join('\n')}\n`;

test('board.questions lists one entry per unfinished roadmap, counted nowhere and without the snoozed ones', async () => {
  const ws = await workspace();
  const plan = (name, rows, questions) => write(path.join(ws.repo, 'docs', name, 'ROADMAP.md'), roadmapOf(rows, questions));
  plan('plan', ['| [T-01](tasks/T-01.md) Work | acme-api | blocked | |'], ['Which gateway?', 'Who signs off?']);
  plan('ideas', ['| B-01 Idea | acme-api | todo | |'], ['Which region first?']);
  plan('later', ['| C-01 Later | acme-api | todo | |'], ['Which year?']);
  plan('shipped', ['| D-01 Done | acme-api | merged | |'], ['Was it worth it?']);
  await cli(ws, 'reindex');
  await cli(ws, 'pin', 'acme-api/ideas');
  await cli(ws, 'snooze', 'acme-api/later', '1h');
  const { server } = await serving(ws);

  const board = JSON.parse(await read(server, '/api/board'));
  const idOf = Object.fromEntries(board.cards.map((c) => [c.ref, c.id]));
  const entry = (ref, count, title, pinned) => ({ roadmap: idOf[ref], ref, project: 'acme-api', count, title, pinned });
  assert.deepEqual(board.questions.sort((a, b) => a.ref.localeCompare(b.ref)), [
    entry('acme-api/ideas', 1, 'Which region first?', true),
    entry('acme-api/plan', 2, 'Which gateway?', false),
  ]);
  assert.deepEqual(board.needsYou.map((i) => `${i.kind} ${i.id}`), ['task T-01']);
  assert.deepEqual(Object.fromEntries(board.cards.map((c) => [c.ref, [c.needsYou, c.state]])), {
    'acme-api/plan': [1, 'needs you'], 'acme-api/ideas': [0, 'idle'], 'acme-api/later': [0, 'idle'],
    'acme-api/shipped': [0, 'done'],
  });
  // The roadmap keeps its own list.
  const view = JSON.parse(await read(server, `/api/roadmaps/${idOf['acme-api/ideas']}`));
  assert.deepEqual([view.openQuestions, view.needsYou], [['Which region first?'], []]);
});

test('next step: cards and the roadmap view carry { step, tasks, why } and never a command or a path', async () => {
  const ws = await workspace();
  const plan = (name, planLine, rows) => write(path.join(ws.repo, 'docs', name, 'ROADMAP.md'),
    `# ${name}: roadmap\nPlan: ${planLine}\n\n## Phases and tasks\n| Task | Repo | Status | PR |\n|---|---|---|---|\n${rows.join('\n')}\n`);
  plan('ready', 'local · docs/ready', ['| T-01 Work | acme-api | todo | |', '| T-02 More | acme-api | todo | |']);
  plan('ingit', 'in git', ['| T-01 Work | acme-api | todo | |']);
  plan('finished', 'local · docs/finished', ['| T-01 Work | acme-api | merged | |']);
  await cli(ws, 'reindex');
  const { server } = await serving(ws);

  const text = await read(server, '/api/board');
  const board = JSON.parse(text);
  const byRef = Object.fromEntries(board.cards.map((c) => [c.ref, c]));
  assert.deepEqual(byRef['acme-api/ready'].next, { step: 'dispatch', tasks: ['T-01', 'T-02'], why: null });
  assert.deepEqual(byRef['acme-api/ingit'].next, { step: null, tasks: [], why: 'plan-not-local' });
  assert.equal(byRef['acme-api/finished'].next, null);
  const view = await read(server, `/api/roadmaps/${byRef['acme-api/ready'].id}`);
  assert.deepEqual(JSON.parse(view).next, byRef['acme-api/ready'].next);
  // No command and no path anywhere in what the board says of it.
  for (const body of [text, view]) assert.doesNotMatch(body, /gutix:ship|"command"/);
  assert.ok(board.cards.every((c) => !c.next || Object.keys(c.next).sort().join() === 'step,tasks,why'));
  assert.ok(!('path' in byRef['acme-api/ready']));
});

test('the roadmap and task views carry stale pull requests and conflict, never the session mark or the desktop id', async () => {
  const pulls = [[1, 'feat/work', 'T-01'], [2, 'claude/side', 'side'], [9, 'release/plan-p1', 'release']].map(([number, head]) => ({
    number, headRefName: head, baseRefName: 'main', title: `PR ${number}`, body: '', state: 'OPEN', isDraft: false,
    mergedAt: null, updatedAt: new Date().toISOString(), url: `https://github.com/acme/acme-api/pull/${number}`,
    reviewDecision: '', statusCheckRollup: [],
  }));
  const ws = await workspace({ gh: `#!/bin/sh\n[ -f "$0.broken" ] && exit 1\necho '${JSON.stringify(pulls)}'\n` });
  write(path.join(ws.repo, 'docs', 'plan', 'ROADMAP.md'),
    roadmapOf(['| [T-01](tasks/T-01.md) Work | acme-api | blocked | [#1](https://github.com/acme/acme-api/pull/1) |'], []).replace('## Phases and tasks\n',
      '## Phases and tasks\n<!-- Release PR: release/plan-p1 → main -->\n'));
  await cli(ws, 'reindex');
  // A session of T-01 working in a worktree on another branch: its pull request is found through the session alone.
  const gitDir = path.join(ws.repo, '.git', 'worktrees', 'side');
  const checkout = path.join(ws.base, 'side');
  write(path.join(checkout, '.git'), `gitdir: ${gitDir}\n`);
  write(path.join(gitDir, 'HEAD'), 'ref: refs/heads/claude/side\n');
  write(path.join(gitDir, 'commondir'), '../..\n');
  const { id } = openable(ws);
  const sessionFile = path.join(ws.env.FLIGHTDECK_HOME, 'sessions', `${id.replace(':', '-')}.json`);
  write(sessionFile, { ...JSON.parse(fs.readFileSync(sessionFile, 'utf8')), cwd: checkout });
  // The server calls nothing: it shows what a command has read.
  await cli(ws, 'waiting');
  let { daemon, server } = await serving(ws);

  const views = async () => {
    const board = await read(server, '/api/board');
    const rid = JSON.parse(board).cards[0].id;
    const roadmap = await read(server, `/api/roadmaps/${rid}`);
    const task = await read(server, `/api/tasks/${rid}.T-01`);
    for (const text of [board, roadmap, task]) assert.doesNotMatch(text, /viaSession|desktopId|local_/);
    const [row] = JSON.parse(roadmap).tasks;
    return { roadmap: JSON.parse(roadmap), row, task: JSON.parse(task), needsYou: JSON.parse(board).needsYou };
  };
  const numbers = (list) => list.map((p) => p.number);
  const fresh = await views();
  // Both the pull request the row names and the session's own are there.
  assert.deepEqual([numbers(fresh.row.pulls), numbers(fresh.task.pulls)], [[1, 2], [1, 2]]);
  assert.deepEqual([fresh.row.conflict, fresh.task.conflict, fresh.needsYou[0].conflict], ['open', 'open', 'open']);
  assert.deepEqual([fresh.row.stalePulls, fresh.task.stalePulls, fresh.roadmap.staleReleasePulls], [[], [], []]);

  const db = await openIndex(ws.home);
  db.exec("UPDATE cache SET fetched_at = fetched_at - 3600000 WHERE key LIKE 'gh:%'");
  db.close();
  write(path.join(ws.env.PATH, 'gh.broken'), '');
  await cli(ws, 'waiting');
  // A new server reads the caches as they are now.
  await daemon.stop();
  ({ daemon, server } = await serving(ws));
  const down = await views();
  // The number the row names stays, as unknown.
  const states = (list) => list.map((p) => `${p.number} ${p.state}`);
  assert.deepEqual([down.row.conflict, down.task.conflict, states(down.row.pulls), states(down.task.pulls)],
    [null, null, ['1 UNKNOWN'], ['1 UNKNOWN']]);
  for (const list of [down.row.stalePulls, down.task.stalePulls, down.roadmap.staleReleasePulls]) {
    assert.ok(list.length && list.every((p) => p.asOf && !('body' in p) && !('identity' in p)), JSON.stringify(list));
  }
  assert.deepEqual([numbers(down.row.stalePulls), numbers(down.roadmap.staleReleasePulls)], [[1], [9]]);
});

test('a request that names another host is refused and learns nothing, whatever else it carries', async () => {
  const ws = await workspace();
  const session = openable(ws);
  const { server } = await serving(ws);
  const { port, token } = server;
  const id = await taskId(server);
  const app = eventStream(port, { 'x-flightdeck-client': 'app' });
  await app.until(/event: hello/, 3000);
  const hosts = ['evil.example', `evil.example:${port}`, `127.0.0.1:${port}.evil.example`, '127.0.0.1', 'localhost',
    `127.0.0.1:${port + 1}`, `[::1]:${port}`];
  for (const host of hosts) {
    for (const target of ['/', '/api/board', '/api/events']) {
      const answer = await request(port, { target, headers: { host } });
      assert.equal(answer.status, 403, `${host} ${target}`);
      assert.ok(!answer.text.includes(token) && !answer.text.includes('Checkout'), `${host} ${target}`);
    }
    // A rebound name with a matching Origin and the right token still gets nowhere.
    const post = await request(port, {
      method: 'POST', target: '/api/snooze', body: { id, mode: '1h' },
      headers: { ...good(server), host, origin: `http://${host}` },
    });
    assert.equal(post.status, 403, host);
    const open = await request(port, {
      method: 'POST', target: '/api/open', body: session, headers: { ...good(server), host, origin: `http://${host}` },
    });
    assert.equal(open.status, 403, host);
    const shown = await request(port, {
      method: 'POST', target: '/api/show', body: { task: 'refused' }, headers: { ...good(server), host, origin: `http://${host}` },
    });
    assert.equal(shown.status, 403, host);
    for (const [target, body] of askRoutes()) {
      const answer = await request(port, { method: 'POST', target, body, headers: { ...good(server), host, origin: `http://${host}` } });
      assert.equal(answer.status, 403, `${host} ${target}`);
    }
  }
  assert.deepEqual(ws.opened, []);
  await noQuestionWaits(server);
  await onlyShows(server, app);
  const absolute = await request(port, { target: 'http://evil.example/' });
  assert.equal(absolute.status, 403);
  assert.deepEqual(await stored(ws), { snoozes: 0, pins: 0 });
  assert.equal((await request(port, { headers: { host: `localhost:${port}` } })).status, 200);
  const open = await request(port, { method: 'POST', target: '/api/open', headers: good(server), body: session });
  assert.deepEqual([open.status, ws.opened.length], [200, 1]);
});

test('a write needs this origin and the token from the header, and writes nothing without both', async () => {
  const ws = await workspace();
  const session = openable(ws);
  const { server } = await serving(ws);
  const { port, token } = server;
  const id = await taskId(server);
  const app = eventStream(port, { 'x-flightdeck-client': 'app' });
  await app.until(/event: hello/, 3000);
  const wrong = `${token.slice(0, -1)}${token.endsWith('A') ? 'B' : 'A'}`;
  const without = (name) => Object.fromEntries(Object.entries(good(server)).filter(([key]) => key !== name));
  const cases = {
    'no token': { headers: without('x-flightdeck-token') },
    'wrong token': { headers: { ...good(server), 'x-flightdeck-token': wrong } },
    'part of the token': { headers: { ...good(server), 'x-flightdeck-token': token.slice(0, 10) } },
    'token in the query only': { headers: without('x-flightdeck-token'), query: `?token=${token}` },
    'no origin': { headers: without('origin') },
    'foreign origin': { headers: { ...good(server), origin: 'https://evil.example' } },
    'opaque origin': { headers: { ...good(server), origin: 'null' } },
    'another localhost port': { headers: { ...good(server), origin: `http://127.0.0.1:${port + 1}` } },
    'origin that starts like ours': { headers: { ...good(server), origin: `http://127.0.0.1:${port}.evil.example` } },
    'origin that is not the host asked': { headers: { ...good(server), origin: `http://localhost:${port}` } },
    'another site, says the browser': { headers: { ...good(server), 'sec-fetch-site': 'cross-site' } },
  };
  for (const [name, { headers, query = '' }] of Object.entries(cases)) {
    // A close, even a dry run, is refused like any other write (T-08).
    for (const [target, body] of [['/api/snooze', { id, mode: '1h' }], ['/api/pin', { id, pinned: true }],
      ['/api/close', { id, dryRun: false, plan: 'x' }], ['/api/close', { id, dryRun: true }], ['/api/open', session],
      ['/api/show', { task: 'refused' }], ...askRoutes()]) {
      const answer = await request(port, { method: 'POST', target: `${target}${query}`, headers, body });
      assert.equal(answer.status, 403, `${name} ${target}`);
    }
  }
  for (const method of ['PUT', 'DELETE', 'PATCH', 'OPTIONS']) {
    assert.equal((await request(port, { method, target: '/api/snooze' })).status, 403, method);
  }
  assert.deepEqual(await stored(ws), { snoozes: 0, pins: 0 });
  assert.deepEqual(ws.opened, []);
  await noQuestionWaits(server);
  await onlyShows(server, app);
  // The routes of a question have no read at all.
  for (const target of ['/api/ask', '/api/question', '/api/answer']) {
    assert.equal((await request(port, { target, headers: good(server) })).status, 405, target);
  }
  // A GET never writes, with every credential or none.
  assert.equal((await request(port, { target: '/api/snooze', headers: good(server) })).status, 404);

  const snoozed = await request(port, { method: 'POST', target: '/api/snooze', headers: good(server), body: { id, mode: '1h' } });
  const pinned = await request(port, { method: 'POST', target: '/api/pin', headers: good(server), body: { id, pinned: true } });
  assert.deepEqual([snoozed.status, pinned.status], [200, 200]);
  assert.deepEqual(await stored(ws), { snoozes: 1, pins: 1 });
  const open = await request(port, { method: 'POST', target: '/api/open', headers: good(server), body: session });
  assert.deepEqual([open.status, ws.opened.length], [200, 1]);
});

test('no answer carries a CORS header, and every one forbids framing', async () => {
  const ws = await workspace();
  const { server } = await serving(ws);
  const headers = { origin: 'https://evil.example' };
  const stream = new Promise((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port: server.port, path: '/api/events', headers, agent: false }, (res) => {
      resolve({ status: res.statusCode, headers: res.headers });
      req.destroy();
    });
    req.on('error', reject);
  });
  const answers = await Promise.all([
    stream,
    request(server.port, { headers }),
    request(server.port, { target: '/api/board', headers }),
    request(server.port, { target: '/api/health', headers }),
    request(server.port, { target: '/sw.js', headers }),
    request(server.port, { target: '/nope', headers }),
    request(server.port, { method: 'OPTIONS', target: '/api/pin', headers }),
    request(server.port, { method: 'POST', target: '/api/pin', headers: { ...good(server), ...headers } }),
    request(server.port, { target: '/api/open', headers }),
    request(server.port, { method: 'OPTIONS', target: '/api/open', headers }),
    request(server.port, { method: 'POST', target: '/api/open', headers: { ...good(server), ...headers } }),
    request(server.port, { headers: { ...headers, host: 'evil.example' } }),
  ]);
  assert.deepEqual(answers.map((a) => a.status), [200, 200, 200, 200, 200, 404, 403, 403, 405, 403, 403, 403]);
  for (const answer of answers) {
    assert.deepEqual(Object.keys(answer.headers).filter((name) => name.startsWith('access-control-')), []);
    assert.equal(answer.headers['x-frame-options'], 'DENY');
    assert.match(answer.headers['content-security-policy'], /frame-ancestors 'none'/);
  }
});

test('a connection that is not this user\'s gets neither the page nor a write, even with the right token', async () => {
  const ws = await workspace();
  const session = openable(ws);
  let listing = () => '';
  const isOwnPeer = createPeerCheck({ platform: 'darwin', run: async () => listing(), uid: 501 });
  const { server } = await serving(ws, { isOwnPeer: (ends) => {
    last = ends;
    return isOwnPeer(ends);
  } });
  let last;
  const line = (from, to) => `p42\nf7\nn127.0.0.1:${from}->127.0.0.1:${to}\n`;
  const strangers = {
    'nothing listed': () => '',
    // What lsof shows for another user's client: only the daemon's own end of the connection.
    'only the server\'s end': () => line(last.localPort, last.remotePort),
    'another client of ours': () => line(last.remotePort + 1, last.localPort),
    'lsof failed': () => {
      throw new Error('exit 1');
    },
  };
  for (const [name, answer] of Object.entries(strangers)) {
    listing = answer;
    const page = await request(server.port);
    assert.equal(page.status, 403, name);
    assert.ok(!page.text.includes(server.token), name);
    assert.equal((await request(server.port, { target: '/api/board' })).status, 403, name);
    const pin = await request(server.port, {
      method: 'POST', target: '/api/pin', headers: good(server), body: { id: 'x', pinned: true },
    });
    assert.equal(pin.status, 403, name);
    const open = await request(server.port, { method: 'POST', target: '/api/open', headers: good(server), body: session });
    assert.equal(open.status, 403, name);
    for (const [target, body] of askRoutes()) {
      assert.equal((await request(server.port, { method: 'POST', target, headers: good(server), body })).status, 403, `${name} ${target}`);
    }
  }
  assert.deepEqual(ws.opened, []);
  listing = () => line(last.remotePort, last.localPort);
  await noQuestionWaits(server);
  const page = await request(server.port);
  assert.equal(page.status, 200);
  assert.ok(page.text.includes(server.token));
  const open = await request(server.port, { method: 'POST', target: '/api/open', headers: good(server), body: session });
  assert.deepEqual([open.status, ws.opened.length], [200, 1]);
});

test('the real lookup finds a socket of this user and none under another uid', async (t) => {
  const accepted = [];
  const server = net.createServer((socket) => accepted.push(socket));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const client = net.connect(server.address().port, '127.0.0.1');
  // Closed even when an assertion fails: an open socket would hang the run instead of failing it.
  t.after(() => {
    client.destroy();
    accepted.forEach((each) => each.destroy());
    server.close();
  });
  await new Promise((resolve) => server.once('connection', resolve));
  const [socket] = accepted;
  const ends = { remotePort: socket.remotePort, localPort: socket.localPort };
  assert.equal(await createPeerCheck()(ends), true);
  const other = process.platform === 'win32' ? { user: 'NOBODY\\nobody' } : { uid: process.getuid() + 1 };
  assert.equal(await createPeerCheck(other)(ends), false);
});

const connects = (host, port) =>
  new Promise((resolve) => {
    const socket = net.connect({ host, port, timeout: 1000 });
    const done = (value) => {
      socket.destroy();
      resolve(value);
    };
    socket.on('connect', () => done(true));
    socket.on('error', () => done(false));
    socket.on('timeout', () => done(false));
  });

test('only 127.0.0.1 is listened on', async () => {
  const { server } = await serving(await workspace());
  assert.equal(server.address().address, '127.0.0.1');
  assert.equal(await connects('127.0.0.1', server.port), true);
  const others = Object.values(os.networkInterfaces()).flat()
    .filter((each) => !each.internal && each.family === 'IPv4').map((each) => each.address);
  for (const host of [...others, '::1']) assert.equal(await connects(host, server.port), false, host);
});

const mode = (file) => fs.statSync(file).mode & 0o777;

test('server.json and the data dir end up the owner\'s alone, and the token goes nowhere else', async () => {
  const ws = await workspace();
  const file = path.join(ws.home, 'server.json');
  // A loose data dir, an old server.json and a leftover temp file, all readable by anyone.
  fs.chmodSync(ws.home, 0o755);
  for (const each of [file, `${file}.${process.pid}.tmp`]) {
    write(each, {});
    fs.chmodSync(each, 0o644);
  }
  const umask = process.umask(0);
  let daemon;
  let server;
  try {
    ({ daemon, server } = await serving(ws));
  } finally {
    process.umask(umask);
  }
  assert.equal(mode(ws.home), 0o700);
  assert.equal(mode(file), 0o600);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { port: server.port, token: server.token, pid: process.pid });
  await taskId(server);
  for (const name of fs.readdirSync(ws.home, { recursive: true })) {
    const each = path.join(ws.home, name);
    if (name !== 'server.json' && fs.statSync(each).isFile()) {
      assert.ok(!fs.readFileSync(each).includes(server.token), name);
    }
  }
  await daemon.stop();
  assert.equal(fs.existsSync(file), false);
});

test('the last port is used again, so an installed app keeps its origin, and another when it is taken', async (t) => {
  const ws = await workspace();
  const first = await serving(ws);
  await first.daemon.stop();
  const second = await serving(ws);
  assert.equal(second.server.port, first.server.port);
  await second.daemon.stop();

  const squatter = net.createServer();
  t.after(() => squatter.listening && squatter.close());
  await new Promise((resolve) => squatter.listen(first.server.port, '127.0.0.1', resolve));
  const third = await serving(ws);
  assert.notEqual(third.server.port, first.server.port);
  await third.daemon.stop();
  await new Promise((resolve) => squatter.close(resolve));
  // The new one is what is remembered, so the next start does not go back to a port someone else held.
  assert.equal((await serving(ws)).server.port, third.server.port);
});

test('only the app\'s own files are served, and the page never with its placeholders', async () => {
  const { server } = await serving(await workspace());
  for (const target of ['/../server.json', '/%2e%2e/%2e%2e/etc/hosts', '/icons/..%2fapp.js', '/icons/../../server/guard.mjs',
    '/server.json', '/../server/guard.mjs', '//etc/hosts', '/etc/hosts']) {
    const { status } = await request(server.port, { target });
    assert.ok(status === 404 || status === 403, `${target} ${status}`);
  }
  for (const target of ['/', '/index.html']) {
    const page = await request(server.port, { target });
    assert.ok(page.text.includes(`content="${server.token}"`) && !page.text.includes('__TOKEN__'), target);
  }
});

test('the page names only files that are served, the manifest and its icons included', async () => {
  const { server } = await serving(await workspace());
  const page = (await request(server.port)).text;
  const manifest = JSON.parse((await request(server.port, { target: '/manifest.webmanifest' })).text);
  const links = [...page.matchAll(/(?:href|src)="(\/[^"]*)"/g)].map((match) => match[1]);
  const icons = manifest.icons.map((icon) => icon.src);
  assert.ok(links.length >= 4 && icons.length >= 4);
  for (const target of [...links, ...icons, '/sw.js', '/offline.html', '/offline.js']) {
    assert.equal((await request(server.port, { target })).status, 200, target);
  }
});

// Reads the stream until an event of this name arrives.
function eventStream(port, headers = {}) {
  let text = '';
  const waiting = [];
  const check = () => waiting.forEach(({ pattern, resolve }) => pattern.test(text) && resolve(text));
  const req = http.get({ host: '127.0.0.1', port, path: '/api/events', headers, agent: false }, (res) => {
    res.setEncoding('utf8');
    res.on('data', (chunk) => {
      text += chunk;
      check();
    });
  });
  req.on('error', () => {});
  const until = (pattern, ms) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`no ${pattern} within ${ms} ms`)), ms);
      waiting.push({ pattern, resolve: (value) => {
        clearTimeout(timer);
        resolve(value);
      } });
      check();
    });
  return { until, close: () => req.destroy() };
}

test('a session file the hook writes reaches /api/events within 2 s, while gh is still being asked', async (t) => {
  // A gh that takes longer than the limit holds the daemon's queue.
  const ws = await workspace({ gh: '#!/bin/sh\n/bin/sleep 4\necho "[]"\n' });
  const { daemon, server } = await serving(ws);
  daemon.run();
  const stream = eventStream(server.port);
  t.after(stream.close);
  await stream.until(/event: hello/, 3000);
  const since = new Date().toISOString();
  write(path.join(ws.home, 'sessions', 'claude-abc.json'), {
    tool: 'claude', sessionId: 'abc', state: 'waiting', reason: 'asked', pending: false, since, lastEvent: since,
    cwd: ws.base, title: null,
  });
  const text = await stream.until(/event: session\ndata: .*claude:abc.*\n/, 2000);
  assert.match(text, /event: session\ndata: \{.*"state":"waiting"/);
});

test('fdeck app trusts a server.json only when that process answers on that port', async () => {
  const ws = await workspace();
  const { server } = await serving(ws);
  assert.deepEqual(await ensureServer(ws.env, { start: () => assert.fail('it was running') }),
    { port: server.port, started: false });

  // Left by a crash: the port is now held by something else, or the pid is gone.
  const stale = [{ port: server.port, pid: process.ppid }, { port: server.port, pid: 2 ** 22 + 1 }, { port: 1, pid: process.pid }];
  for (const record of stale) {
    fs.writeFileSync(path.join(ws.home, 'server.json'), JSON.stringify(record));
    let starts = 0;
    await assert.rejects(ensureServer(ws.env, { start: () => (starts += 1), waitMs: 100, pollMs: 20 }), /app does not answer/);
    assert.equal(starts, 0, 'a beating daemon is not started twice');
  }

  const empty = await workspace();
  let starts = 0;
  await assert.rejects(ensureServer(empty.env, { start: () => (starts += 1), waitMs: 100, pollMs: 20 }), /did not start/);
  assert.equal(starts, 1);
});

test('fdeck app puts a task or a roadmap in the fragment, and nothing of it in the path', () => {
  assert.equal(appUrl(4000), 'http://127.0.0.1:4000/');
  assert.equal(appUrl(4000, { task: 'ab12.T-02' }), 'http://127.0.0.1:4000/#/t/ab12.T-02');
  assert.equal(appUrl(4000, { roadmap: 'a/../b?x#y' }), 'http://127.0.0.1:4000/#/r/a%2F..%2Fb%3Fx%23y');
});

test('the daemon is started through its LaunchAgent only when that agent serves this data dir', async () => {
  const ws = await workspace();
  const env = { ...ws.env, FLIGHTDECK_LAUNCH_AGENTS: path.join(ws.base, 'agents') };
  const calls = [];
  const spawned = [];
  const options = {
    platform: 'darwin', uid: 501,
    runner: async (args) => {
      calls.push(args[0]);
      return { code: 0, stdout: '' };
    },
    launch: (command, args) => {
      spawned.push(args.at(-1));
      return { unref() {} };
    },
  };
  write(plistPath(env), plistText({ env: { ...env, FLIGHTDECK_HOME: path.join(ws.base, 'other') } }));
  assert.equal(await startDaemon(env, options), 'process');
  assert.deepEqual([calls, spawned], [[], ['daemon']]);
  write(plistPath(env), plistText({ env }));
  assert.equal(await startDaemon(env, options), 'launchd');
  assert.deepEqual([calls.at(-1), spawned.length], ['kickstart', 1]);
});

// startDaemon with nothing real started: `spawned` gets the environment each daemon of its own would have had.
function starter({ kickstart = 0 } = {}) {
  const calls = [];
  const spawned = [];
  const options = {
    platform: 'darwin', uid: 501,
    runner: async (args) => {
      calls.push(args[0]);
      return { code: args[0] === 'kickstart' ? kickstart : 0, stdout: '' };
    },
    launch: (command, args, { env }) => {
      spawned.push(env);
      return { unref() {} };
    },
  };
  return { calls, spawned, options };
}

test('a daemon started on its own gets its PATH first and then the stored PATH folders it lacks, once each', async () => {
  const base = tempDir();
  const env = { FLIGHTDECK_HOME: base, FLIGHTDECK_LAUNCH_AGENTS: tempDir(), PATH: '/usr/bin:/bin', LANG: 'C' };
  const before = { ...env };
  write(path.join(base, 'app.json'), { path: '/opt/acme/bin:/usr/bin:/opt/acme tools/bin:/opt/acme/bin:/bin' });
  const { spawned, options } = starter();
  assert.equal(await startDaemon(env, options), 'process');
  assert.deepEqual(spawned, [{ ...before, PATH: '/usr/bin:/bin:/opt/acme/bin:/opt/acme tools/bin' }]);
  assert.deepEqual(env, before, 'the environment given is left as it was');
});

test('the stored PATH is neither read nor merged through the LaunchAgent, only if its kickstart fails', async (t) => {
  const base = tempDir();
  const env = { FLIGHTDECK_HOME: base, FLIGHTDECK_LAUNCH_AGENTS: tempDir(), PATH: '/usr/bin' };
  const before = { ...env };
  const stored = path.join(base, 'app.json');
  write(stored, { path: '/opt/acme/bin' });
  write(plistPath(env), plistText({ env }));
  const reads = t.mock.method(fs, 'readFileSync');
  const readStored = () => reads.mock.calls.filter((call) => call.arguments[0] === stored).length;

  const loaded = starter();
  assert.equal(await startDaemon(env, loaded.options), 'launchd');
  assert.deepEqual([loaded.calls.at(-1), loaded.spawned, readStored()], ['kickstart', [], 0]);
  assert.deepEqual(env, before);

  const failing = starter({ kickstart: 1 });
  assert.equal(await startDaemon(env, failing.options), 'process');
  assert.deepEqual(failing.spawned, [{ ...before, PATH: '/usr/bin:/opt/acme/bin' }]);
});

test('with no usable stored PATH the daemon starts with the environment given, and takes absolute folders only', async () => {
  const start = async (content, given = { PATH: '/usr/bin' }) => {
    const base = tempDir();
    if (content !== undefined) write(path.join(base, 'app.json'), content);
    const env = { FLIGHTDECK_HOME: base, FLIGHTDECK_LAUNCH_AGENTS: tempDir(), ...given };
    const { spawned, options } = starter();
    assert.equal(await startDaemon(env, options), 'process');
    const { FLIGHTDECK_HOME, FLIGHTDECK_LAUNCH_AGENTS, ...rest } = spawned[0];
    return rest;
  };
  const unusable = [
    undefined, '{ "path": "/opt/ac', 'null', { node: '/opt/acme/node' }, { path: 7 }, { path: ['/opt/acme/bin'] },
    { path: '' }, { path: 'bin:./tools:..::~/bin' },
  ];
  for (const content of unusable) {
    assert.deepEqual(await start(content), { PATH: '/usr/bin' }, JSON.stringify(content));
  }
  assert.deepEqual(await start({ path: 'bin::/opt/acme/bin:./tools' }), { PATH: '/usr/bin:/opt/acme/bin' });
  // With none of its own there is nothing to put first, and no empty entry, which would mean the current folder.
  for (const given of [{}, { PATH: '' }]) {
    assert.deepEqual(await start({ path: '/opt/acme/bin' }, given), { PATH: '/opt/acme/bin' });
  }
  assert.deepEqual(await start(undefined, {}), {});
});

test('only an app stream gets notify and show, and every app stream follows the board as the web app does', async (t) => {
  const ws = await workspace();
  const { server } = await serving(ws);
  const id = await taskId(server);
  const [page, lookalike, app] = [{}, { 'x-flightdeck-client': 'App' }, { 'x-flightdeck-client': 'app' }]
    .map((headers) => eventStream(server.port, headers));
  const all = [page, lookalike, app];
  t.after(() => all.forEach((stream) => stream.close()));
  await Promise.all(all.map((stream) => stream.until(/event: hello/, 3000)));

  const note = { id: 'a1', title: 'Flightdeck', body: 'Asked you something: Work', target: { open: 'claude:acme' } };
  assert.deepEqual([server.notify(note), server.show({ task: 'T-01', roadmap: null })], [1, 1]);
  // A board change sent after both: whatever a stream was going to get before it has arrived.
  await request(server.port, { method: 'POST', target: '/api/snooze', headers: good(server), body: { id, mode: '1h' } });
  const texts = await Promise.all(all.map((stream) => stream.until(/event: board/, 5000)));
  for (const text of texts.slice(0, 2)) assert.doesNotMatch(text, /event: (notify|show)/);
  assert.ok(texts[2].includes(`event: notify\ndata: ${JSON.stringify(note)}\n\n`));
  assert.ok(texts[2].includes('event: show\ndata: {"task":"T-01","roadmap":null}\n\n'));
  const boards = (text) => text.match(/event: board\ndata: .*/g);
  assert.deepEqual(boards(texts[2]), boards(texts[0]));

  app.close();
  const deadline = Date.now() + 3000;
  while (server.notify(note) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual([server.notify(note), server.watching()], [0, true]);
});

test('POST /api/show tells the app a screen, and refuses both ids, anything but text and a read', async (t) => {
  const ws = await workspace();
  const { server } = await serving(ws);
  const app = eventStream(server.port, { 'x-flightdeck-client': 'app' });
  t.after(app.close);
  await app.until(/event: hello/, 3000);
  const send = (body) => request(server.port, { method: 'POST', target: '/api/show', headers: good(server), body });

  for (const body of [{ task: 'a', roadmap: 'b' }, { task: 5 }, { roadmap: ['b'] }, { task: null }, { task: '' },
    { task: 'https://evil.example/' }, { roadmap: 'claude://claude.ai/x' }]) {
    assert.equal((await send(body)).status, 400, JSON.stringify(body));
  }
  for (const method of ['GET', 'HEAD']) {
    assert.equal((await request(server.port, { method, target: '/api/show', headers: good(server) })).status, 405, method);
  }
  // Only the two ids are passed on, whatever else a body carries.
  for (const body of [{ task: 'acme-api/plan:T-01' }, { roadmap: 'ab12' }, { url: 'https://evil.example/' }]) {
    const answer = await send(body);
    assert.deepEqual([answer.status, JSON.parse(answer.text)], [200, { ok: true }]);
  }
  const text = await app.until(/(event: show[^]*){3}\n\n/, 3000);
  assert.deepEqual(text.match(/(?<=event: show\ndata: ).*/g).map((data) => JSON.parse(data)), [
    { task: 'acme-api/plan:T-01', roadmap: null }, { task: null, roadmap: 'ab12' }, { task: null, roadmap: null },
  ]);
});

test('a change in what gh last said of a release pull request reaches the page', async () => {
  const release = {
    number: 9, headRefName: 'release/plan-p1', baseRefName: 'main', title: 'PR 9', body: '', state: 'OPEN', isDraft: false,
    mergedAt: null, updatedAt: new Date().toISOString(), url: 'https://github.com/acme/acme-api/pull/9',
    reviewDecision: '', statusCheckRollup: [],
  };
  const ws = await workspace({ gh: `#!/bin/sh\n[ -f "$0.broken" ] && exit 1\necho '${JSON.stringify([release])}'\n` });
  write(path.join(ws.repo, 'docs', 'plan', 'ROADMAP.md'),
    roadmapOf(['| T-01 Work | acme-api | blocked | |'], []).replace('## Phases and tasks\n',
      '## Phases and tasks\n<!-- Release PR: release/plan-p1 → main -->\n'));
  await cli(ws, 'reindex');
  await cli(ws, 'waiting');
  const edit = async (sql) => {
    const db = await openIndex(ws.home);
    db.exec(sql);
    db.close();
  };
  await edit("UPDATE cache SET fetched_at = fetched_at - 3600000 WHERE key LIKE 'gh:%'");
  write(path.join(ws.env.PATH, 'gh.broken'), '');
  await cli(ws, 'waiting');
  const { server } = await serving(ws);
  const version = async () => JSON.parse(await read(server, '/api/board')).version;
  // Reads everything again: opening an unknown id asks for what is true now.
  const reread = async () => {
    const answer = await request(server.port, { method: 'POST', target: '/api/open', headers: good(server), body: { id: 'claude:acme-none' } });
    assert.equal(answer.status, 404);
    return version();
  };
  const first = await version();
  assert.equal(await reread(), first, 'nothing changed');
  // Only the stale copy of the release pull request changes.
  await edit("UPDATE cache SET last_value = replace(last_value, 'PR 9', 'PR 9 renamed') WHERE key LIKE 'gh:%'");
  assert.equal(await reread(), first + 1);
});

test('POST /api/close names a repo to sweep or a task, never both, and a sweep run needs the plan of its dry run', async () => {
  const ws = await workspace();
  const { server } = await serving(ws);
  const id = await taskId(server);
  const send = async (body) => {
    const answer = await request(server.port, { method: 'POST', target: '/api/close', headers: good(server), body });
    return { status: answer.status, body: JSON.parse(answer.text) };
  };

  for (const body of [
    { repo: 'acme-api', id, dryRun: true }, { dryRun: true }, { repo: '', dryRun: true }, { repo: 5, dryRun: true },
    { repo: 'acme-api' }, { repo: 'acme-api', dryRun: false }, { repo: 'acme-api', dryRun: false, plan: 7 },
  ]) assert.equal((await send(body)).status, 400, JSON.stringify(body));
  assert.equal((await send({ repo: 'acme-nowhere', dryRun: true })).status, 404);

  // The plan of the repo comes back with the fingerprint a run is given; a fingerprint that is not it runs nothing.
  const dry = await send({ repo: 'acme-api', dryRun: true });
  assert.deepEqual([dry.status, dry.body.dryRun, dry.body.plan.label, typeof dry.body.plan.fingerprint], [200, true, 'acme-api', 'string']);
  const stale = await send({ repo: 'acme-api', dryRun: false, plan: 'not-the-fingerprint' });
  assert.deepEqual([stale.status, stale.body.changed, stale.body.result], [200, true, undefined]);
});

test('POST /api/close sweep of a repo name that two repos share is a 409 and plans nothing', async () => {
  const ws = await workspace();
  const twin = path.join(ws.base, 'projects', 'other', 'acme-api');
  write(path.join(twin, '.git', 'config'), '[remote "origin"]\n\turl = https://github.com/globex/acme-api.git\n');
  write(path.join(twin, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  assert.equal(await main(['reindex'], { env: ws.env, cwd: ws.base, stdout: { write() {} }, stderr: { write() {} } }), 0);
  const { server } = await serving(ws);
  const answer = await request(server.port, { method: 'POST', target: '/api/close', headers: good(server), body: { repo: 'acme-api', dryRun: true } });
  assert.equal(answer.status, 409);
  assert.equal(JSON.parse(answer.text).plan, undefined);
});
