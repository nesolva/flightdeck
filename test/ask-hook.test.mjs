// `fdeck hook claude ask`: answers go to Claude only when they fit the question that was asked. Against a fake
// server that keeps the contract of POST /api/ask.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { writeOut } from '../src/hooks/ask.mjs';
import { askCommand } from '../src/hooks/install.mjs';
import { runHook } from '../src/hooks/run.mjs';

const BIN = fileURLToPath(new URL('../bin/deck.mjs', import.meta.url));
const SESSION = '11111111-2222-4333-8444-555555555555';
const TOKEN = 'token-for-this-test';
const MARKER = 'SYNTHETIC-QUESTION-TEXT';
const temps = [];
const servers = [];
after(() => {
  servers.forEach((server) => {
    server.close();
    server.closeAllConnections();
  });
  temps.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true }));
});

const QUESTIONS = [
  {
    question: 'Which database for acme-api?',
    header: 'Database',
    multiSelect: false,
    options: [{ label: 'Postgres', description: 'relational' }, { label: 'SQLite', description: 'embedded' }],
  },
  {
    question: 'Which regions?',
    header: 'Regions',
    multiSelect: true,
    options: [{ label: 'eu-west', description: 'a' }, { label: 'us-east', description: 'b' }, { label: 'ap-south', description: 'c' }],
  },
];
const TOOL_INPUT = { questions: QUESTIONS, metadata: { source: 'acme-api' } };
const payload = (over = {}) => ({ session_id: SESSION, tool_name: 'AskUserQuestion', tool_input: TOOL_INPUT, ...over });

function tempHome() {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fdeck-ask-')));
  temps.push(home);
  return home;
}

// A server that holds each request until `handle` says how to end it.
async function fakeServer(handle) {
  const seen = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const entry = { headers: req.headers, url: req.url, method: req.method, body: JSON.parse(Buffer.concat(chunks).toString('utf8') || 'null'), gone: false };
      res.on('close', () => (entry.gone = true));
      seen.push(entry);
      handle(res, entry);
    });
  });
  servers.push(server);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { port: server.address().port, seen };
}

const json = (status, body) => (res) => {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(typeof body === 'string' ? body : JSON.stringify(body));
};

function withServer(home, { port, pid = process.pid, token = TOKEN }) {
  fs.writeFileSync(path.join(home, 'server.json'), `${JSON.stringify({ port, token, pid })}\n`);
}

async function run(home, body) {
  let out = '';
  const input = typeof body === 'string' ? body : JSON.stringify(body);
  const code = await runHook(['claude', 'ask'], { env: { FLIGHTDECK_HOME: home }, stdin: Readable.from([input]), write: (text) => (out += text) });
  return { code, out };
}

const expected = (answers) => ({
  hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow', updatedInput: { ...TOOL_INPUT, answers } } },
});

test('the hook answers the question with what the user chose, and leaves the tool input as it was', async () => {
  const cases = [
    ['one option, several options joined', [{ options: [1] }, { options: [0, 2] }], { 'Which database for acme-api?': 'SQLite', 'Which regions?': 'eu-west, ap-south' }],
    ['free text', [{ options: [], other: 'Something else' }, { options: [1] }], { 'Which database for acme-api?': 'Something else', 'Which regions?': 'us-east' }],
    ['free text beside options', [{ options: [0] }, { options: [2], other: 'and sa-east' }], { 'Which database for acme-api?': 'Postgres', 'Which regions?': 'ap-south, and sa-east' }],
  ];
  for (const [name, answers, texts] of cases) {
    const home = tempHome();
    const server = await fakeServer(json(200, { answers }));
    withServer(home, server);
    const { code, out } = await run(home, payload());
    assert.equal(code, 0, name);
    assert.equal(out, JSON.stringify(expected(texts)), name);
    const [request] = server.seen;
    assert.deepEqual([request.method, request.url, request.body], ['POST', '/api/ask', { session: `claude:${SESSION}`, questions: QUESTIONS }], name);
    assert.equal(request.headers['x-flightdeck-token'], TOKEN);
    assert.equal(request.headers.origin, `http://127.0.0.1:${server.port}`);
  }
});

test('the hook prints from the real entry point and exits 0', async () => {
  const home = tempHome();
  const server = await fakeServer(json(200, { answers: [{ options: [0] }, { options: [1] }] }));
  withServer(home, server);
  const child = await spawnHook(home, payload());
  assert.deepEqual([child.code, child.stderr], [0, '']);
  assert.equal(child.stdout, JSON.stringify(expected({ 'Which database for acme-api?': 'Postgres', 'Which regions?': 'us-east' })));
});

function spawnHook(home, body, { onSpawn } = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [BIN, 'hook', 'claude', 'ask'], { env: { ...process.env, FLIGHTDECK_HOME: home }, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => (stdout += chunk));
    child.stderr.on('data', (chunk) => (stderr += chunk));
    child.on('close', (code, signal) => resolve({ code, signal, stdout, stderr }));
    child.stdin.end(JSON.stringify(body));
    onSpawn?.(child);
  });
}

test('the hook stays silent, exits 0 and prints nothing when it has no answer to give', async () => {
  const fits = [{ options: [0] }, { options: [1] }];
  const bad = {
    'status 204': json(204, ''),
    'status 400': json(400, { error: 'x' }),
    'status 403': json(403, { error: 'x' }),
    'status 503': json(503, { error: 'x' }),
    'broken body': json(200, '{"answers": [{"opt'),
    'not an object': json(200, '[]'),
    'no answers': json(200, {}),
    'cut half way': (res) => {
      res.writeHead(200, { 'content-length': '500' });
      res.write('{"answers":');
      setTimeout(() => res.socket.destroy(), 10);
    },
    'dropped before any answer': (res) => res.socket.destroy(),
    'a whole answer on a cut connection': (res) => {
      res.writeHead(200, { 'content-length': '500' });
      res.write(JSON.stringify({ answers: fits }));
      setTimeout(() => res.socket.destroy(), 10);
    },
    'index out of range': json(200, { answers: [{ options: [2] }, { options: [1] }] }),
    'negative index': json(200, { answers: [{ options: [-1] }, { options: [1] }] }),
    'index is not a number': json(200, { answers: [{ options: ['0'] }, { options: [1] }] }),
    'fewer answers than questions': json(200, { answers: [{ options: [0] }] }),
    'more answers than questions': json(200, { answers: [...fits, { options: [0] }] }),
    'two options for a single choice': json(200, { answers: [{ options: [0, 1] }, { options: [1] }] }),
    'an option and a text for a single choice': json(200, { answers: [{ options: [0], other: 'x' }, { options: [1] }] }),
    'nothing for a multiple choice': json(200, { answers: [{ options: [0] }, { options: [] }] }),
    'the same option twice': json(200, { answers: [{ options: [0] }, { options: [1, 1] }] }),
    'empty text': json(200, { answers: [{ options: [], other: '' }, { options: [1] }] }),
    'text that is not text': json(200, { answers: [{ options: [], other: 3 }, { options: [1] }] }),
  };
  for (const [name, handle] of Object.entries(bad)) {
    const home = tempHome();
    withServer(home, await fakeServer(handle));
    assert.deepEqual(await run(home, payload()), { code: 0, out: '' }, name);
  }

  const answering = await fakeServer(json(200, { answers: fits }));
  const other = {
    'no server.json': () => {},
    'server.json that is not ours': (home) => fs.writeFileSync(path.join(home, 'server.json'), '[1]'),
    'a port nothing listens on': (home) => withServer(home, { port: 1 }),
    'a server whose process is gone': (home) => withServer(home, { port: answering.port, pid: 2 ** 22 + 1 }),
  };
  for (const [name, setup] of Object.entries(other)) {
    const home = tempHome();
    setup(home);
    assert.deepEqual(await run(home, payload()), { code: 0, out: '' }, name);
  }
  assert.equal(answering.seen.length, 0, 'a dead server.json asks nothing');

  const home = tempHome();
  withServer(home, answering);
  const unasked = {
    'another tool': payload({ tool_name: 'ExitPlanMode' }),
    'no session': payload({ session_id: undefined }),
    'no questions': payload({ tool_input: { questions: [] } }),
    'an option without a label': payload({ tool_input: { questions: [{ question: 'Q?', options: [{}] }] } }),
    'the same question twice': payload({ tool_input: { questions: [QUESTIONS[0], QUESTIONS[0]] } }),
    'not JSON': 'this is not json {',
    'JSON but not an object': '[1, 2]',
    'empty stdin': '',
  };
  for (const [name, body] of Object.entries(unasked)) assert.deepEqual(await run(home, body), { code: 0, out: '' }, name);
  const broken = new Readable({ read() { this.destroy(new Error('closed')); } });
  const out = [];
  assert.equal(await runHook(['claude', 'ask'], { env: { FLIGHTDECK_HOME: home }, stdin: broken, write: (text) => out.push(text) }), 0);
  assert.deepEqual(out, []);
  assert.equal(answering.seen.length, 0, 'nothing that is not a question reaches the server');
});

test('the hook does not linger: it leaves at once without a daemon, and with SIGTERM while it waits', async () => {
  const gone = tempHome();
  withServer(gone, { port: 1 });
  const started = Date.now();
  const refused = await spawnHook(gone, payload());
  assert.deepEqual([refused.code, refused.stdout, refused.stderr], [0, '', '']);
  assert.ok(Date.now() - started < 1000, `took ${Date.now() - started} ms`);

  for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) {
    const home = tempHome();
    let reached;
    const arrived = new Promise((resolve) => (reached = resolve));
    const server = await fakeServer((res, entry) => reached(entry));
    withServer(home, server);
    let child;
    const result = spawnHook(home, payload(), { onSpawn: (spawned) => (child = spawned) });
    const entry = await arrived;
    assert.equal(entry.gone, false);
    child.kill(signal);
    const done = await result;
    assert.deepEqual([done.code, done.stdout, done.stderr], [0, '', ''], signal);
    await cut(entry, signal);
  }
});

const cut = async (entry, what, ms = 1000) => {
  for (let waited = 0; waited < ms && !entry.gone; waited += 20) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(entry.gone, true, `the connection to the server was cut (${what})`);
};

// Claude runs the command as installed, through a shell. Stopping only that shell still ends the wait.
test('the hook does not outlive the shell that runs it', async () => {
  const home = tempHome();
  let reached;
  const arrived = new Promise((resolve) => (reached = resolve));
  withServer(home, await fakeServer((res, entry) => reached(entry)));
  const shell = spawn('/bin/sh', ['-c', askCommand({ node: process.execPath, script: BIN })], {
    env: { ...process.env, FLIGHTDECK_HOME: home }, stdio: ['pipe', 'pipe', 'ignore'],
  });
  let stdout = '';
  shell.stdout.on('data', (chunk) => (stdout += chunk));
  shell.stdin.end(JSON.stringify(payload()));
  const entry = await arrived;
  const exited = new Promise((resolve) => shell.on('exit', resolve));
  shell.kill('SIGKILL');
  await exited;
  await cut(entry, 'shell killed', 3000);
  assert.equal(stdout, '');
});

test('an answer that cannot be written in time is not written whole, and the hook goes on', () => {
  const again = () => Object.assign(new Error('again'), { code: 'EAGAIN' });
  const taken = [];
  let calls = 0;
  // A pipe that takes part of the text, asks to wait, then takes the rest.
  writeOut('{"a":1}', 1, { write: (fd, bytes, from) => {
    calls += 1;
    if (calls === 2) throw again();
    const part = bytes.subarray(from, calls === 1 ? from + 3 : undefined);
    taken.push(part.toString());
    return part.length;
  } });
  assert.equal(taken.join(''), '{"a":1}');
  // A pipe nobody reads: it gives up instead of trying for ever.
  assert.throws(() => writeOut('{"a":1}', 1, { write: () => { throw again(); }, deadlineMs: 50 }), { code: 'EAGAIN' });
});

test('the hook keeps no text: the question reaches neither the log nor the disk', async () => {
  const questions = [{ question: `${MARKER}?`, options: [{ label: `${MARKER}-a` }, { label: `${MARKER}-b` }] }];
  const input = payload({ tool_input: { questions } });
  const scenarios = [
    json(200, { answers: [{ options: [1] }] }),
    json(200, { answers: [{ options: [9] }] }),
    json(400, { error: 'x' }),
    json(200, '{"answers": ['),
    (res) => res.socket.destroy(),
  ];
  for (const handle of scenarios) {
    const home = tempHome();
    withServer(home, await fakeServer(handle));
    await run(home, input);
    const child = await spawnHook(home, input);
    assert.equal(child.stderr.includes(MARKER), false);
    for (const name of fs.readdirSync(home, { recursive: true })) {
      const file = path.join(home, name);
      if (fs.statSync(file).isFile()) assert.equal(fs.readFileSync(file, 'utf8').includes(MARKER), false, name);
    }
  }
  const home = tempHome();
  assert.equal((await run(home, input)).out, '');
  assert.deepEqual(fs.readdirSync(home), [], 'with no daemon it does not even log');
});
