// What the app writes of Flightdeck's own things (roadmaps, tasks, pages, results, the update), what it serves that is not
// its own (result files, plugin frames), the MCP server, and setup's checks. All on synthetic data, with a real server.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { main } from '../src/cli/_main.mjs';
import { answer as mcp } from '../src/cli/mcp.mjs';
import { likelyRoots } from '../src/cli/_checks.mjs';
import { createDaemon } from '../src/daemon/daemon.mjs';
import { rangeOf } from '../src/server/files.mjs';
import { applyUpdate, checkUpdate, installation, isNewer, updateStatus } from '../src/platform/update.mjs';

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
function tempDir() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fdeck-own-')));
  temps.push(dir);
  return dir;
}

// The project acme-shop with a roadmap in a file (Catalog) and one of Flightdeck's own (Checkout), served.
async function serving() {
  const base = tempDir();
  const repo = path.join(base, 'projects', 'acme-shop');
  write(path.join(repo, '.git', 'config'), '[remote "origin"]\n\turl = https://github.com/acme/acme-shop.git\n');
  write(path.join(repo, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  write(path.join(repo, 'docs', 'plan', 'ROADMAP.md'), '# Catalog: roadmap\n\n## Phases and tasks\n| Task | Repo | Status | PR |\n|---|---|---|---|\n| T-01 Photos | acme-shop | todo | |\n');
  const home = path.join(base, 'home');
  write(path.join(home, 'config.json'), JSON.stringify({ roots: [path.join(base, 'projects')] }));
  const env = {
    FLIGHTDECK_HOME: home, FLIGHTDECK_DESKTOP_SESSIONS: path.join(base, 'none'), PATH: path.join(base, 'bin'), HOME: base,
    CLAUDE_CONFIG_DIR: path.join(base, '.claude'), CODEX_HOME: path.join(base, '.codex'),
  };
  const cli = async (...argv) => {
    let out = '';
    const code = await main(argv, { env, cwd: repo, stdout: { write: (t) => (out += t) }, stderr: { write: (t) => (out += t) } });
    return { code, out };
  };
  await cli('reindex');
  await cli('plan', 'new', 'Checkout', '--task', 'Model', '--task', 'Screen');
  const daemon = createDaemon({ env, notify: async () => {}, openSession: async () => ({ code: 0 }) });
  daemons.push(daemon);
  assert.equal((await daemon.open()).ok, true);
  const { port, token } = await daemon.serve({});
  const ask = (method, target, { body, headers = {} } = {}) => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: target, agent: false, headers: { host: `127.0.0.1:${port}`, ...headers } }, (res) => {
      const parts = [];
      res.on('data', (chunk) => parts.push(chunk));
      res.on('end', () => {
        const bytes = Buffer.concat(parts);
        const json = /json/.test(res.headers['content-type'] ?? '') && bytes.length ? JSON.parse(bytes) : null;
        resolve({ status: res.statusCode, headers: res.headers, bytes, text: bytes.toString(), json });
      });
    });
    req.on('error', reject);
    req.end(body === undefined ? undefined : JSON.stringify(body));
  });
  const credentials = { origin: `http://127.0.0.1:${port}`, 'x-flightdeck-token': token, 'content-type': 'application/json' };
  const board = async () => (await ask('GET', '/api/board')).json;
  return {
    base, repo, home, env, cli, daemon, port, board,
    get: (target, headers) => ask('GET', target, { headers }),
    post: (target, body, headers = credentials) => ask('POST', target, { body, headers }),
    card: async (title) => (await board()).cards.find((card) => card.title === title),
    task: async (tid) => (await board()).tasks.find((task) => task.tid === tid && task.roadmapTitle === 'Checkout'),
  };
}
const ws = await serving();

test('api: a roadmap is made, added to, changed and set to run on its own', async () => {
  const made = await ws.post('/api/plan', { action: 'create', title: 'Returns', goal: 'Send it back', tasks: ['Form', { title: 'Label', depends: ['T-01'] }], repo: 'acme-shop' });
  assert.equal(made.status, 200);
  const read = async () => (await ws.get(`/api/roadmaps/${encodeURIComponent(made.json.id)}`)).json;
  let detail = await read();
  assert.deepEqual([detail.title, detail.own, detail.folder, detail.autopilot.on], ['Returns', true, ws.repo, false]);
  assert.equal((await ws.post('/api/plan', { id: made.json.id, action: 'add', tasks: ['Refund'] })).status, 200);
  assert.equal((await ws.post('/api/plan', { id: made.json.id, action: 'edit', title: 'Easy returns' })).status, 200);
  assert.equal((await ws.post('/api/plan', { id: made.json.id, action: 'autopilot', on: true })).status, 200);
  detail = await read();
  assert.deepEqual([detail.title, detail.autopilot.on, detail.tasks.length], ['Easy returns', true, 3]);
  assert.equal((await ws.post('/api/plan', { id: made.json.id, action: 'autopilot', on: false })).status, 200);
  for (const body of [{ action: 'create', title: '' }, { action: 'create', title: 'x', repo: 'elsewhere' }, { id: made.json.id, action: 'autopilot', on: 'yes' }, { id: made.json.id, action: 'constructor' }]) {
    assert.equal((await ws.post('/api/plan', body)).status, 400, JSON.stringify(body));
  }
  assert.equal((await ws.post('/api/plan', { id: 'nothing', action: 'edit', title: 'x' })).status, 404);
});

test('api: a task goes from start to done, with its question, its criteria and what happened', async () => {
  const { id } = await ws.task('T-01');
  const act = (action, more) => ws.post('/api/task', { id, action, ...more });
  assert.equal((await act('edit', { criteria: ['The table is there'] })).status, 200);
  assert.equal((await act('start')).status, 200);
  await ws.cli('task', 'ask', 'checkout:T-01', 'Which currency?');
  assert.equal((await ws.task('T-01')).status, 'needs you');
  assert.ok((await ws.board()).needsYou.some((item) => item.task === id));
  assert.equal((await act('answer', { text: 'Pesos' })).status, 200);
  assert.equal((await act('check', { number: 1, checked: true })).status, 200);
  assert.equal((await act('done', { text: 'The table exists' })).status, 200);
  const detail = (await ws.get(`/api/tasks/${encodeURIComponent(id)}`)).json;
  assert.deepEqual(detail.events.map((event) => event.kind).reverse(), ['edited', 'started', 'asked', 'answered', 'checked', 'done']);
  assert.equal(detail.events.at(-1).actor, 'user');
  assert.equal((await act('nothing')).status, 400);
  // T-02 is moved before it, and dropped.
  const second = (await ws.task('T-02')).id;
  assert.equal((await ws.post('/api/task', { id: second, action: 'drop', text: 'Not now' })).status, 200);
  assert.equal((await ws.task('T-02')).status, 'dropped');
});

test('api: a roadmap that is a file is never written, only its results are kept beside it', async () => {
  const file = path.join(ws.repo, 'docs', 'plan', 'ROADMAP.md');
  const before = fs.readFileSync(file, 'utf8');
  const catalog = await ws.card('Catalog');
  assert.equal((await ws.post('/api/plan', { id: catalog.id, action: 'edit', title: 'x' })).status, 409);
  const { json } = await ws.get(`/api/roadmaps/${encodeURIComponent(catalog.id)}`);
  assert.equal((await ws.post('/api/task', { id: json.tasks[0].id, action: 'start' })).status, 409);
  assert.equal(fs.readFileSync(file, 'utf8'), before);
});

test('api: pages are saved, put in order and put back, and a wrong one says what is wrong', async () => {
  const saved = await ws.post('/api/page', { action: 'save', page: { name: 'Mine', icon: 'star', blocks: [{ block: 'deck', options: { group: 'roadmap' } }] } });
  assert.equal(saved.status, 200);
  const { id } = saved.json.page;
  const bad = await ws.post('/api/page', { action: 'save', page: { name: 'Mine', blocks: [{ block: 'deck', options: { group: 'moon' } }] } });
  assert.deepEqual([bad.status, /deck: group is one of/.test(bad.json.message)], [400, true]);
  assert.equal((await ws.post('/api/page', { action: 'order', order: [id] })).status, 200);
  assert.equal((await ws.board()).pages[0].id, id);
  assert.equal((await ws.post('/api/page', { action: 'reset', id })).status, 200);
  assert.ok(!(await ws.board()).pages.some((page) => page.id === id));
  assert.equal((await ws.post('/api/page', { action: 'reset', id })).status, 404);
  const { blocks } = (await ws.get('/api/blocks')).json;
  assert.ok(blocks.deck.options.group.choices.roadmap);
});

test('the writes are refused without the token, from another site, and with a read', async () => {
  for (const target of ['/api/plan', '/api/task', '/api/page', '/api/result', '/api/update']) {
    assert.equal((await ws.post(target, { action: 'create', title: 'Forged' }, { 'content-type': 'application/json' })).status, 403, target);
    assert.equal((await ws.post(target, { action: 'create', title: 'Forged' }, { origin: 'http://evil.example', 'x-flightdeck-token': 'x' })).status, 403, target);
    assert.equal((await ws.get(target)).status, 405, target);
  }
  assert.ok(!JSON.stringify(await ws.board()).includes('Forged'));
});

test('results: versions, ranges and types are served so that no file can act as the app', async () => {
  const make = path.join(ws.base, 'made');
  write(path.join(make, 'front.svg'), '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
  write(path.join(make, 'page.html'), '<script>document.title = 1</script>');
  write(path.join(make, 'scene.blend'), 'BLENDER-v300');
  write(path.join(make, 'turn.mp4'), '0123456789');
  const add = async (...argv) => JSON.parse((await ws.cli('result', 'add', 'checkout:T-01', ...argv, '--json')).out.split('\n')[0]);
  const first = await add(path.join(make, 'front.svg'), '--name', 'Front');
  const second = await add(path.join(make, 'front.svg'), '--name', 'Front', '--note', 'Warmer');
  assert.deepEqual([second.versions, second.note], [2, 'Warmer']);
  // It is a copy: the file the agent made can go.
  fs.rmSync(path.join(make, 'front.svg'));
  const svg = await ws.get(`/files/${first.id}`);
  assert.equal(svg.headers['content-type'], 'image/svg+xml');
  assert.match(svg.headers['content-security-policy'], /default-src 'none'.*sandbox/);
  const page = await ws.get(`/files/${(await add(path.join(make, 'page.html'))).id}`);
  assert.match(page.headers['content-security-policy'], /^sandbox allow-scripts; default-src 'none'/);
  assert.ok(!page.headers['content-security-policy'].includes('allow-same-origin'));
  const blend = await ws.get(`/files/${(await add(path.join(make, 'scene.blend'))).id}`);
  assert.match(blend.headers['content-disposition'], /^attachment; filename="scene\.blend"$/);
  const video = `/files/${(await add(path.join(make, 'turn.mp4'))).id}`;
  const part = await ws.get(video, { range: 'bytes=2-4' });
  assert.deepEqual([part.status, part.text, part.headers['content-range']], [206, '234', 'bytes 2-4/10']);
  assert.equal((await ws.get(video, { range: 'bytes=50-' })).status, 416);
  assert.deepEqual([rangeOf('bytes=-3', 10), rangeOf('bytes=5-99', 10), rangeOf('items=1-2', 10)], [{ start: 7, end: 9 }, { start: 5, end: 9 }, null]);
  assert.match((await ws.get(`${video}?download`)).headers['content-disposition'], /^attachment/);
  // Not found is not found, and another site cannot embed one.
  for (const target of ['/files/0000000000000000', '/files/..', '/files/index.sqlite']) assert.equal((await ws.get(target)).status, 404, target);
  assert.equal((await ws.get(video, { 'sec-fetch-site': 'cross-site' })).status, 403);

  const task = (await ws.get(`/api/tasks/${encodeURIComponent((await ws.task('T-01')).id)}`)).json;
  const front = task.results.find((result) => result.name === 'Front');
  assert.deepEqual([front.versions, front.older.map((old) => old.id)], [2, [first.id]]);
  assert.equal((await ws.post('/api/result', { action: 'remove', id: second.id })).status, 200);
  assert.equal((await ws.get(`/files/${second.id}`)).status, 404);
  assert.equal((await ws.get(`/files/${first.id}`)).status, 200);
  const refused = await ws.cli('result', 'add', 'checkout:T-01', 'https://user:secret@example.com/x');
  assert.equal(refused.code, 2);
  assert.ok(!refused.out.includes('secret'));
  assert.equal((await ws.cli('result', 'add', 'checkout:T-01', path.join(make, 'gone.png'))).code, 1);
});

test('plugins: one starts from a working block, is served alone in a sandbox, and a broken one says why', async () => {
  assert.equal((await ws.cli('plugin', 'list')).code, 3);
  assert.match((await ws.cli('plugin', 'new', 'week', '--title', 'My week')).out, /created .*plugins.week/);
  assert.equal((await ws.cli('plugin', 'new', 'week')).code, 1);
  assert.equal((await ws.cli('plugin', 'new', '../out')).code, 2);
  const frame = await ws.get('/frame/week');
  assert.equal(frame.status, 200);
  assert.match(frame.headers['content-security-policy'], /^sandbox allow-scripts; default-src 'none'/);
  assert.ok(!/connect-src|allow-same-origin/.test(frame.headers['content-security-policy']));
  assert.equal(frame.headers['x-frame-options'], 'SAMEORIGIN');
  assert.ok(!frame.text.includes('x-flightdeck-token'));
  // A closing tag inside its code does not end the script.
  write(path.join(ws.home, 'plugins', 'week', 'index.js'), 'document.body.textContent = "</script><img src=x>";');
  assert.ok(!(await ws.get('/frame/week')).text.includes('</script><img'));

  assert.equal((await ws.cli('page', 'block', 'ahora', 'plugin:week', '--set', 'limit=3', '--place', '1')).code, 0);
  assert.deepEqual((await ws.board()).pages[0].blocks[0].options, { limit: 3 });
  assert.equal((await ws.cli('page', 'block', 'ahora', 'plugin:week', '--set', 'colour=red')).code, 2);
  write(path.join(ws.home, 'plugins', 'week', 'plugin.json'), '{ not json');
  const listed = await ws.cli('plugin', 'list');
  assert.deepEqual([listed.code, /week {2}BROKEN: plugin\.json/.test(listed.out)], [1, true]);
  assert.equal((await ws.get('/frame/week')).status, 404);
  assert.equal((await ws.cli('page', 'reset', 'ahora')).code, 0);
});

test('mcp: an agent makes and follows a roadmap; what is the user\'s to decide stays out of reach', async () => {
  const context = { env: ws.env, cwd: ws.base };
  const ask = (method, params) => mcp({ jsonrpc: '2.0', id: 1, method, params }, context);
  const use = async (name, args) => (await ask('tools/call', { name, arguments: args })).result;
  const hello = await ask('initialize', { protocolVersion: '2025-03-26' });
  assert.deepEqual([hello.result.protocolVersion, hello.result.serverInfo.name], ['2025-03-26', 'flightdeck']);
  assert.equal(await mcp({ jsonrpc: '2.0', method: 'notifications/initialized' }, context), null);
  assert.equal((await ask('resources/list')).error.code, -32601);
  for (const tool of (await ask('tools/list')).result.tools) assert.ok(tool.description && tool.inputSchema.type === 'object' && !tool.argv, tool.name);

  const made = await use('flightdeck_create_roadmap', { title: 'Gift cards', folder: ws.repo, tasks: [{ title: 'Design' }, { title: 'Sell', depends: ['T-01'] }] });
  assert.equal(made.isError, false, made.content[0].text);
  const taken = await use('flightdeck_next_task', { roadmap: 'acme-shop/gift-cards', folder: ws.repo });
  assert.match(taken.content[0].text, /T-01 {2}in progress {2}Design/);
  assert.match((await use('flightdeck_status', {})).content[0].text, /gift-cards/);
  // A text that looks like an option is a text.
  assert.equal((await use('flightdeck_update_task', { task: 'gift-cards:T-01', action: 'note', text: '--json' })).isError, false);
  assert.equal((await use('flightdeck_update_task', { task: 'gift-cards:T-01', action: 'done', text: 'Drawn' })).isError, false);
  assert.match((await use('flightdeck_show', { ref: 'gift-cards:T-01' })).content[0].text, /merged|done/);

  for (const args of [['config', 'set', 'autopilot.enabled', 'true'], ['close', 'gift-cards'], ['update'], ['plan', 'autopilot', 'gift-cards', 'on'], ['plan', 'new', 'x', '--autopilot'], ['plan', 'new', 'x', '--auto'], []]) {
    assert.equal((await use('flightdeck_command', { args, folder: ws.repo })).isError, true, args.join(' '));
  }
  await ws.daemon.tick();
  assert.equal((await ws.card('Gift cards')).autopilot, false);
  assert.equal((await use('flightdeck_show', {})).isError, true);
  assert.equal((await use('toString', {})).isError, true);
});

test('update: the registry is asked once a day, and only a newer version is offered', async () => {
  assert.deepEqual([isNewer('0.10.0', '0.9.9'), isNewer('0.7.0', '0.7.0'), isNewer('0.6.1', '0.7.0'), isNewer('1.0.0', '1.0.0-beta.1'), isNewer('1.0.0; rm', '0.1.0')], [true, false, false, true, false]);
  const home = tempDir();
  const asked = [];
  const get = (version) => async (url) => (asked.push(url), { ok: true, json: async () => ({ version }) });
  const now = Date.parse('2026-01-10T10:00:00Z');
  assert.equal((await checkUpdate(home, { get: get('99.1.0'), now })).available, true);
  await checkUpdate(home, { get: get('99.2.0'), now: now + 3_600_000 });
  assert.deepEqual(asked, ['https://registry.npmjs.org/@nesolva%2fflightdeck/latest']);
  // A failure keeps what was known, and says so.
  const failed = await checkUpdate(home, { force: true, now, get: async () => { throw new Error('offline'); } });
  assert.deepEqual([failed.latest, failed.error], ['99.1.0', 'offline']);
  // Whatever the registry says goes to npm as an argument: only a plain version is taken.
  await checkUpdate(home, { force: true, now, get: get('99.9.9 --registry=http://evil') });
  assert.equal(updateStatus(home).latest, '99.1.0');
});

test('update: npm puts the version found in place, under the prefix it came from; a failure says what to run', async () => {
  const base = tempDir();
  const home = path.join(base, 'home');
  const root = path.join(base, 'lib', 'node_modules', '@nesolva', 'flightdeck');
  write(path.join(root, 'package.json'), '{"version":"0.7.0"}');
  const script = path.join(root, 'bin', 'deck.mjs');
  write(script, '');
  write(path.join(home, 'update.json'), JSON.stringify({ latest: '0.8.0', checkedAt: '2026-01-10T10:00:00Z' }));
  assert.deepEqual(installation(script, 'linux'), { kind: 'npm', root, prefix: base });
  const ran = [];
  const runner = (answer) => async (command, args) => (ran.push(args), answer);
  const done = await applyUpdate(home, { env: {}, script, platform: 'linux', npm: '/npm-cli.js', runner: runner({ code: 0, stdout: '', stderr: '' }) });
  assert.deepEqual(done, { ok: true, version: '0.8.0' });
  assert.deepEqual(ran, [['/npm-cli.js', 'install', '--global', '--prefix', base, '--no-fund', '--no-audit', '@nesolva/flightdeck@0.8.0'], [script, 'install']]);
  const denied = await applyUpdate(home, { env: {}, script, platform: 'linux', npm: '/npm-cli.js', runner: runner({ code: 243, stdout: '', stderr: 'npm error code EACCES' }) });
  assert.deepEqual([denied.ok, /no permission.*npm i -g/.test(denied.error)], [false, true]);
  // On Windows the packages are right under the prefix.
  const other = path.join(base, 'elsewhere', 'package.json');
  write(other, '{"version":"0.7.0"}');
  assert.equal(installation(path.join(base, 'elsewhere', 'bin', 'deck.mjs'), 'linux').kind, 'other');
  // The app's answer when this copy is the last one.
  assert.deepEqual((await ws.post('/api/update', { action: 'apply' })).json.ok, false);
});

test('doctor: says each thing that is missing with the command for it, and finds where the projects are', async () => {
  const { code, out } = await ws.cli('doctor', '--json');
  const found = new Map(out.split('\n').filter(Boolean).map((line) => JSON.parse(line)).map((each) => [each.id, each]));
  assert.equal(code, 1);
  assert.deepEqual([found.get('hooks-claude').state, found.get('hooks-claude').fix], ['fail', 'fdeck install']);
  assert.equal(found.get('roots').state, 'ok');
  assert.equal(found.get('daemon').state, 'ok');
  assert.ok([...found.values()].every((each) => each.type === 'check' && each.text && (each.state === 'ok' || each.fix)));
  assert.deepEqual((await ws.get('/api/welcome')).status, 200);
  assert.deepEqual(likelyRoots(ws.base), ['~/projects']);
});
