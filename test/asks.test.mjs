import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { main } from '../src/cli/_main.mjs';
import { createDaemon } from '../src/daemon/daemon.mjs';
import { MAX_ASKS, MISSING_MS, createAsks, questionsOf } from '../src/server/asks.mjs';

const temps = [];
const daemons = [];
after(async () => {
  await Promise.all(daemons.map((daemon) => daemon.stop()));
  temps.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true }));
});

const MARK = 'zz-marker-7f3a';
const SESSION = 'claude:acme-s1';
const QUESTIONS = [
  { question: `Which store ${MARK}?`, header: 'Store', multiSelect: false, options: [{ label: 'Acme' }, { label: 'Globex' }] },
  { question: 'Which extras?', multiSelect: true, options: [{ label: 'Fig' }, { label: 'Plum' }, { label: 'Pear' }] },
];

// The asks themselves, with the clock and the ids in hand.
function bench() {
  let clock = 1000;
  let n = 0;
  const settled = [];
  const asks = createAsks({ now: () => clock, newId: () => `q${(n += 1)}` });
  const add = (session = SESSION, questions = QUESTIONS) => asks.add(session, questions, (...call) => settled.push(call));
  return { asks, add, settled, tick: (ms) => (clock += ms) };
}

test('ask round trip: the question is read, answered, and the waiting hook gets the answers', () => {
  const { asks, add, settled } = bench();
  const { id } = add();
  assert.deepEqual(asks.forSession(SESSION), { ask: id, questions: asks.forSession(SESSION).questions });
  assert.equal(asks.forSession(SESSION).questions[0].question, QUESTIONS[0].question);
  const answers = [{ options: [1] }, { options: [0, 2], other: 'Kiwi' }];
  assert.deepEqual(asks.answer(id, answers), { ok: true });
  assert.deepEqual(settled, [[200, { answers }]]);
  assert.equal(asks.forSession(SESSION), null);
});

test('the server refuses an answer that does not fit the questions, and the question stays open', () => {
  const { asks, add, settled } = bench();
  const { id } = add();
  const refused = {
    'index out of range': [{ options: [2] }, { options: [0] }],
    'negative index': [{ options: [-1] }, { options: [0] }],
    'not an index': [{ options: ['0'] }, { options: [0] }],
    'two options in a simple question': [{ options: [0, 1] }, { options: [0] }],
    'neither option nor text': [{ options: [] }, { options: [0] }],
    'no options key and no text': [{}, { options: [0] }],
    'option and text in a simple question': [{ options: [0], other: 'x' }, { options: [0] }],
    'blank text': [{ options: [], other: '  ' }, { options: [0] }],
    'text that is not text': [{ options: [], other: 3 }, { options: [0] }],
    'a multiple question with nothing': [{ options: [0] }, { options: [] }],
    'the same option twice': [{ options: [0] }, { options: [1, 1] }],
    'too few answers': [{ options: [0] }],
    'too many answers': [{ options: [0] }, { options: [0] }, { options: [0] }],
    'not a list': { options: [0] },
    'an answer that is not an object': [0, { options: [0] }],
  };
  for (const [name, answers] of Object.entries(refused)) {
    assert.deepEqual(asks.answer(id, answers), { invalid: true }, name);
  }
  assert.deepEqual(settled, []);
  assert.equal(asks.forSession(SESSION).ask, id);
  assert.deepEqual(asks.answer(id, [{ options: [], other: 'Initech' }, { options: [], other: 'Kiwi' }]), { ok: true });
});

test('a question that is not a shape a person can answer is not kept, and only what is shown is', () => {
  const ok = { question: 'Q?', options: [{ label: 'a' }, { label: 'b' }] };
  for (const value of [null, [], 'text', Array(5).fill(ok), [{ question: 'Q?', options: [] }], [{ options: [{ label: 'a' }] }],
    [{ question: 'Q?', options: [{ label: 'a' }, {}] }], [{ question: 'x'.repeat(9000), options: [{ label: 'a' }] }],
    [{ question: 'Q?', options: Array(9).fill({ label: 'a' }) }], [ok, null]]) {
    assert.equal(questionsOf(value), null, JSON.stringify(value)?.slice(0, 40));
  }
  // Anything else the tool's input carries stays behind.
  const [kept] = questionsOf([{ ...ok, token: 'x', options: [{ label: 'a', extra: 1, description: 'd' }, { label: 'b' }] }]);
  assert.deepEqual(kept, { question: 'Q?', header: null, multiSelect: false, options: [{ label: 'a', description: 'd' }, { label: 'b' }] });
});

test('an answered once question gives 404 the second time and never reaches the hook twice', () => {
  const { asks, add, settled } = bench();
  const { id } = add();
  assert.deepEqual(asks.answer(id, [{ options: [0] }, { options: [1] }]), { ok: true });
  assert.deepEqual(asks.answer(id, [{ options: [1] }, { options: [1] }]), { gone: true });
  assert.deepEqual(asks.answer('nope', []), { gone: true });
  assert.deepEqual(asks.answer(undefined, []), { gone: true });
  assert.equal(settled.length, 1);
});

test('an old ask id of the same session does not answer the new question', () => {
  const { asks, add, settled } = bench();
  const old = add().id;
  const next = add().id;
  // The first was let go, so its hook is not left waiting.
  assert.deepEqual(settled, [[204, undefined]]);
  assert.deepEqual(asks.answer(old, [{ options: [0] }, { options: [0] }]), { gone: true });
  assert.equal(asks.forSession(SESSION).ask, next);
  assert.equal(settled.length, 1);
  assert.deepEqual(asks.answer(next, [{ options: [0] }, { options: [0] }]), { ok: true });
});

test('an ask is released when the session record moves on, and not by the permission request of the same question', () => {
  const record = (state, reason, ms, pending = false) => ({ id: SESSION, state, reason, pending, lastEvent: new Date(ms).toISOString() });
  // The permission request lands before the question, after it, or both ways round: the question stays.
  for (const requestAt of [900, 1500]) {
    const { asks, add, settled, tick } = bench();
    add();
    tick(1);
    asks.reconcile([record('waiting', 'asked', requestAt, true)]);
    assert.deepEqual(settled, [], `permission request at ${requestAt}`);
    assert.equal(asks.has(SESSION), true);
  }
  // Answered in the app, interrupted, ended, or a turn that ended asking in its text: the record moved on and is not
  // asking this question.
  for (const [state, reason] of [['working', null], ['permission', null], ['waiting', 'idle'], ['waiting', 'done'], ['ended', null], ['waiting', 'asked']]) {
    const { asks, add, settled } = bench();
    add();
    asks.reconcile([record(state, reason, 2000)]);
    assert.deepEqual(settled, [[204, undefined]], `${state} ${reason}`);
    assert.equal(asks.has(SESSION), false);
  }
  // An older record, or another session: nothing moved that this question can tell.
  const { asks, add, settled, tick } = bench();
  add();
  asks.reconcile([record('working', null, 500), { ...record('working', null, 5000), id: 'claude:acme-other' }]);
  assert.deepEqual(settled, []);
  // A session that is not on the board cannot be answered from it: after a while its question goes back to Claude,
  // and one that shows up again in time starts over.
  asks.reconcile([]);
  tick(MISSING_MS - 1);
  asks.reconcile([]);
  assert.deepEqual(settled, [], 'missing for a moment');
  asks.reconcile([record('waiting', 'asked', 900, true)]);
  asks.reconcile([]);
  tick(MISSING_MS - 1);
  asks.reconcile([]);
  assert.deepEqual(settled, [], 'back in time');
  tick(1);
  asks.reconcile([]);
  assert.deepEqual(settled, [[204, undefined]]);
});

// ---- Through the daemon's server, with its own data folder ----

function tempDir() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fdeck-ask-')));
  temps.push(dir);
  return dir;
}

const write = (file, content) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content));
};

// A daemon that serves and watches, with one session of its own asking a question. `isOwnPeer` stands in for the
// same-user check: the guard's other checks are the real ones.
async function setup({ run = true } = {}) {
  const base = tempDir();
  const home = path.join(base, 'home');
  write(path.join(home, 'config.json'), { roots: [] });
  const env = { FLIGHTDECK_HOME: home, FLIGHTDECK_DESKTOP_SESSIONS: path.join(base, 'desktop'), PATH: tempDir() };
  const daemon = createDaemon({ env, notify: async () => {}, openSession: async () => ({ code: 0 }) });
  daemons.push(daemon);
  assert.equal((await daemon.open()).ok, true);
  const server = await daemon.serve({ isOwnPeer: async () => true });
  if (run) daemon.run();
  const record = (state, reason, pending, at = new Date().toISOString()) => {
    write(path.join(home, 'sessions', 'claude-acme-s1.json'), {
      tool: 'claude', sessionId: 'acme-s1', state, reason, pending, since: at, lastEvent: at, cwd: base, title: 'Pick a store',
    });
    return at;
  };
  record('waiting', 'asked', true);
  return { base, home, env, daemon, server, record };
}

function post(server, target, body, { abort = false } = {}) {
  let req;
  const done = new Promise((resolve, reject) => {
    req = http.request({
      host: '127.0.0.1', port: server.port, method: 'POST', path: target, agent: false,
      headers: {
        host: `127.0.0.1:${server.port}`, origin: `http://127.0.0.1:${server.port}`, 'x-flightdeck-token': server.token,
        'content-type': 'application/json',
      },
    }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => (text += chunk));
      res.on('end', () => resolve({ status: res.statusCode, json: text ? JSON.parse(text) : null }));
    });
    req.on('error', (error) => (abort ? resolve({ status: null }) : reject(error)));
    req.end(JSON.stringify(body));
  });
  return { done, cut: () => req.destroy() };
}

const get = (server, target) =>
  new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port: server.port, path: target, agent: false }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => (text += chunk));
      res.on('end', () => resolve(text));
    }).on('error', reject);
  });

const within = (promise, ms, what) =>
  Promise.race([promise, new Promise((_, reject) => setTimeout(() => reject(new Error(`${what} did not happen in ${ms} ms`)), ms).unref())]);

async function until(check, what, ms = 4000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`${what} did not happen in ${ms} ms`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

const board = async (server) => JSON.parse(await get(server, '/api/board'));
const answerable = async (server) => (await board(server)).loose.find((s) => s.id === SESSION)?.answerable;

test('ask round trip over the server: open until answered, then 200 with the answers', async () => {
  const { server } = await setup({ run: false });
  const held = post(server, '/api/ask', { session: SESSION, questions: QUESTIONS });
  await until(() => post(server, '/api/question', { id: SESSION }).done.then((r) => r.status === 200), 'the question to be read');
  const read = await post(server, '/api/question', { id: SESSION }).done;
  assert.equal(read.json.questions.length, 2);
  assert.match(read.json.ask, /^[\w-]{16,}$/);
  let finished = false;
  held.done.then(() => (finished = true));
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.equal(finished, false, 'the response stays open');
  const answers = [{ options: [0] }, { options: [1, 2] }];
  assert.deepEqual((await post(server, '/api/answer', { ask: read.json.ask, answers }).done).json, { ok: true });
  assert.deepEqual(await within(held.done, 2000, 'the answer'), { status: 200, json: { answers } });
});

test('an answered once question is 404 over the server, a bad answer is 400 and keeps it, a bad body is never kept', async () => {
  const { server } = await setup({ run: false });
  const held = post(server, '/api/ask', { session: SESSION, questions: QUESTIONS });
  const { json } = await until(async () => {
    const r = await post(server, '/api/question', { id: SESSION }).done;
    return r.status === 200 && r;
  }, 'the question to be read');
  const answer = (ask, answers) => post(server, '/api/answer', { ask, answers }).done;
  assert.equal((await answer(json.ask, [{ options: [9] }, { options: [0] }])).status, 400);
  assert.equal((await post(server, '/api/answer', { answers: [] }).done).status, 400);
  assert.equal((await answer(json.ask, [{ options: [0] }, { options: [0] }])).status, 200);
  assert.equal((await answer(json.ask, [{ options: [1] }, { options: [1] }])).status, 404);
  assert.equal((await held.done).status, 200);
  for (const body of [{ session: 'acme-s1', questions: QUESTIONS }, { session: SESSION, questions: [] },
    { session: SESSION, questions: [{ question: 'x', options: [] }] }, { questions: QUESTIONS }]) {
    assert.equal((await post(server, '/api/ask', body).done).status, 400);
  }
  assert.equal((await post(server, '/api/question', { id: SESSION }).done).status, 404);
});

// Without `run()` nothing watches the session files: the waiting question reads them itself.
test('an ask is released over the server when the session moves on, not by the permission request of the same question', async () => {
  const { server, record } = await setup({ run: false });
  const held = post(server, '/api/ask', { session: SESSION, questions: QUESTIONS });
  await until(() => answerable(server), 'the question to show');
  // The permission request of this very question comes later: still asking.
  await new Promise((resolve) => setTimeout(resolve, 20));
  const requested = record('waiting', 'asked', true);
  await until(async () => (await board(server)).loose.find((s) => s.id === SESSION)?.since === requested, 'the record to be read');
  assert.equal(await answerable(server), true);
  // The user answers in Claude, and the turn ends with a question in its text: a newer record, not this question.
  await new Promise((resolve) => setTimeout(resolve, 20));
  record('waiting', 'asked', false);
  assert.deepEqual(await within(held.done, 5000, 'the release'), { status: 204, json: null });
  assert.equal(await answerable(server), false);
});

test('a new question of a session replaces its old one, and with every place taken a question is refused', async () => {
  const { server } = await setup({ run: false });
  const read = async (id) => {
    const r = await post(server, '/api/question', { id }).done;
    return r.status === 200 && r.json.ask;
  };
  const first = post(server, '/api/ask', { session: SESSION, questions: QUESTIONS });
  const firstId = await until(() => read(SESSION), 'the first question');
  const second = post(server, '/api/ask', { session: SESSION, questions: QUESTIONS }, { abort: true });
  assert.deepEqual(await within(first.done, 2000, 'the first to be let go'), { status: 204, json: null });
  const secondId = await until(async () => (await read(SESSION)) !== firstId && read(SESSION), 'the second question');
  assert.notEqual(secondId, firstId);

  const others = Array.from({ length: MAX_ASKS - 1 }, (_, i) => `claude:acme-f${i}`);
  const held = others.map((session) => post(server, '/api/ask', { session, questions: QUESTIONS }, { abort: true }));
  await until(async () => (await Promise.all(others.map(read))).every(Boolean), 'every place taken');
  const refused = await post(server, '/api/ask', { session: 'claude:acme-late', questions: QUESTIONS }).done;
  assert.equal(refused.status, 503);
  assert.equal(await read('claude:acme-late'), false);
  // The one that was there keeps its question.
  assert.equal(await read(SESSION), secondId);
  [second, ...held].forEach((each) => each.cut());
});

test('a question may be larger than any other request, up to a limit of its own', async () => {
  const { server } = await setup({ run: false });
  const padded = (bytes) => ({ session: SESSION, questions: QUESTIONS, pad: 'x'.repeat(bytes) });
  const tooLarge = await post(server, '/api/ask', padded(48 * 1024), { abort: true }).done;
  assert.equal(tooLarge.status, 413);
  assert.equal((await post(server, '/api/question', { id: SESSION }).done).status, 404, 'nothing was kept');
  assert.equal((await post(server, '/api/question', { id: SESSION, pad: 'x'.repeat(12 * 1024) }).done).status, 413);
  const held = post(server, '/api/ask', padded(12 * 1024), { abort: true });
  await until(async () => (await post(server, '/api/question', { id: SESSION }).done).status === 200, 'the question to be kept');
  held.cut();
});

test('when the hook goes away its question leaves the board, and stopping the server with one open ends it', async () => {
  const { server, daemon } = await setup({ run: false });
  const first = post(server, '/api/ask', { session: SESSION, questions: QUESTIONS }, { abort: true });
  await until(() => answerable(server), 'the question to show');
  const { json } = await post(server, '/api/question', { id: SESSION }).done;
  first.cut();
  await until(async () => (await answerable(server)) === false, 'the question to leave the board');
  assert.equal((await post(server, '/api/question', { id: SESSION }).done).status, 404);
  // An answer sent after that reaches nobody, and says so.
  assert.equal((await post(server, '/api/answer', { ask: json.ask, answers: [{ options: [0] }, { options: [0] }] }).done).status, 404);

  const second = post(server, '/api/ask', { session: SESSION, questions: QUESTIONS });
  await until(() => answerable(server), 'the question to show again');
  await within(daemon.stop(), 3000, 'the daemon to stop');
  assert.deepEqual(await within(second.done, 2000, 'the release'), { status: 204, json: null });
});

test('a question and its answer are never written: no file of the data folder holds them', async () => {
  const { server, base } = await setup();
  const held = post(server, '/api/ask', { session: SESSION, questions: QUESTIONS });
  await until(() => answerable(server), 'the question to show');
  const { json } = await post(server, '/api/question', { id: SESSION }).done;
  const text = `answer ${MARK}`;
  await post(server, '/api/answer', { ask: json.ask, answers: [{ options: [0] }, { options: [], other: text }] }).done;
  assert.equal((await held.done).status, 200);
  // A refused ask is not written either, nor logged.
  await post(server, '/api/ask', { session: 'nope', questions: QUESTIONS }).done;
  await new Promise((resolve) => setTimeout(resolve, 300));
  const holding = [];
  const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).forEach((entry) => {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) return walk(file);
    if (fs.readFileSync(file).includes(MARK)) holding.push(file);
    return null;
  });
  walk(base);
  assert.deepEqual(holding, []);
});

test('a session is answerable on the board without a word of the question, and the CLI does not change', async () => {
  const { server, env, base } = await setup({ run: false });
  const before = [];
  const cli = async (...argv) => {
    let out = '';
    await main(argv, { env, cwd: base, stdout: { write: (t) => (out += t) }, stderr: { write() {} } });
    return out;
  };
  before.push(await cli('waiting', '--json'), await cli('sessions', '--json'));
  assert.equal(await answerable(server), false);
  const held = post(server, '/api/ask', { session: SESSION, questions: QUESTIONS });
  await until(() => answerable(server), 'the question to show');
  const text = await get(server, '/api/board');
  assert.ok(!text.includes(MARK) && !text.includes('Which extras'), 'no question text on the board');
  const item = JSON.parse(text).needsYou.find((i) => i.session === SESSION);
  assert.equal(item.answerable, true);
  assert.deepEqual([await cli('waiting', '--json'), await cli('sessions', '--json')], before);
  assert.ok(!before.join('').includes('answerable'));
  // What the server reads to let a question go stays inside, on the board too.
  assert.ok(![...before, text].join('').includes('"pending"'));
  const { json } = await post(server, '/api/question', { id: SESSION }).done;
  await post(server, '/api/answer', { ask: json.ask, answers: [{ options: [0] }, { options: [1] }] }).done;
  await held.done;
});
