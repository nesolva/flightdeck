// The project view: `fdeck project show` and `GET /api/project/<name>`, with real repositories, a stub `gh` and a real
// daemon serving. Synthetic data only.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { main } from '../src/cli/_main.mjs';
import { repoState } from '../src/collect/git.mjs';
import { createDaemon } from '../src/daemon/daemon.mjs';

const DAY = 24 * 60 * 60 * 1000;
const mac = process.platform === 'darwin';
const GIT = execFileSync('/usr/bin/env', ['which', 'git']).toString().trim();
const GIT_ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.com',
};

const temps = [];
const daemons = [];
after(async () => {
  await Promise.all(daemons.map((daemon) => daemon.stop()));
  temps.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true }));
});

function tempDir() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fdeck-view-')));
  temps.push(dir);
  return dir;
}

const write = (file, content) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content));
};

// A real repository; `commit()` adds a file and returns the new sha.
function repository(dir, { origin } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  const git = (...args) => execFileSync(GIT, ['-C', dir, ...args], { env: GIT_ENV, stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
  git('init', '-q', '-b', 'main');
  if (origin) git('remote', 'add', 'origin', origin);
  let n = 0;
  const commit = () => {
    write(path.join(dir, `file-${++n}.txt`), `${n}\n`);
    git('add', '.');
    git('commit', '-q', '-m', `change ${n}`);
    return git('rev-parse', 'HEAD');
  };
  return { dir, git, commit };
}

const ago = (days) => new Date(Date.now() - days * DAY).toISOString();
const pr = (number, more = {}) => ({
  number, title: `PR ${number}`, url: `https://github.com/acme/acme-api/pull/${number}`,
  author: { login: 'octo-dev', is_bot: false }, isDraft: false, updatedAt: ago(1), ...more,
});

// `gh` that writes down each call and answers from files: `search.json`, `open-<repo>.json`, or fails with `down`.
function stubGh() {
  const dir = tempDir();
  write(path.join(dir, 'gh'), `#!/bin/sh
echo "$@ in \${PWD##*/}" >> '${dir}/calls'
[ -f '${dir}/down' ] && { echo 'gh is down' >&2; exit 1; }
case "$1 $2" in
  'search prs') /bin/cat '${dir}/search.json' 2>/dev/null || echo '[]' ;;
  'pr list') /bin/cat "${dir}/open-\${PWD##*/}.json" 2>/dev/null || echo '[]' ;;
esac
`);
  fs.chmodSync(path.join(dir, 'gh'), 0o755);
  fs.symlinkSync(GIT, path.join(dir, 'git'));
  const calls = () => (fs.existsSync(path.join(dir, 'calls')) ? fs.readFileSync(path.join(dir, 'calls'), 'utf8') : '');
  return {
    dir,
    calls,
    search: (list) => write(path.join(dir, 'search.json'), list),
    open: (name, list) => write(path.join(dir, `open-${name}.json`), list),
    breakAll: () => write(path.join(dir, 'down'), ''),
  };
}

// `acme-api` (uncommitted file, one commit ahead of its upstream, a blocked roadmap task) and `acme-web`, in the
// configured project Acme, then indexed. `extra` are more repo names, `projects` the config's.
async function workspace({ names = [], projects = { Acme: ['acme-*'] }, gh = stubGh(), roadmap = true, sessions = false } = {}) {
  const base = tempDir();
  const root = path.join(base, 'projects');
  const origin = (name) => `https://github.com/acme/${name}`;
  const api = repository(path.join(root, 'acme-api'), { origin: origin('acme-api') });
  const first = api.commit();
  api.git('config', 'branch.main.remote', 'origin');
  api.git('config', 'branch.main.merge', 'refs/heads/main');
  api.commit();
  api.git('update-ref', 'refs/remotes/origin/main', first);
  write(path.join(api.dir, 'untracked.txt'), 'wip\n');
  if (roadmap) {
    write(path.join(api.dir, 'docs', 'plan', 'ROADMAP.md'),
      '# Checkout: roadmap\n\n## Phases and tasks\n| Task | Repo | Status | PR |\n|---|---|---|---|\n' +
      '| [T-01](tasks/T-01.md) Work | acme-api | blocked | |\n');
  }
  const web = repository(path.join(root, 'acme-web'), { origin: origin('acme-web') });
  web.commit();
  for (const name of names) repository(path.join(root, name)).commit();
  const home = path.join(base, 'home');
  write(path.join(home, 'config.json'), { roots: [root], projects });
  if (sessions) {
    // One session of T-01, and one loose in acme-web that asks for a permission (a wait of the project).
    const since = new Date().toISOString();
    const record = (id, cwd, title, state) => write(path.join(home, 'sessions', `claude-${id}.json`), {
      tool: 'claude', sessionId: id, state, reason: state === 'permission' ? 'permission' : 'working', pending: state === 'permission',
      since, lastEvent: since, cwd, title,
    });
    record('acme-linked', api.dir, 'T-01 Work', 'working');
    record('acme-loose', web.dir, 'Loose chore', 'permission');
  }
  const env = { FLIGHTDECK_HOME: home, FLIGHTDECK_DESKTOP_SESSIONS: path.join(base, 'desktop'), PATH: gh.dir };
  const ws = { base, root, home, env, gh, api };
  assert.equal((await fdeck(ws, ['reindex'])).code, 0);
  return ws;
}

// The command as `bin/deck.mjs` runs it, with what it printed.
async function fdeck(ws, argv) {
  const out = [];
  const err = [];
  const code = await main(argv, { env: ws.env, cwd: ws.root, stdout: { write: (t) => out.push(t) }, stderr: { write: (t) => err.push(t) } });
  const stdout = out.join('');
  return { code, stdout, lines: stdout.trim().split('\n'), stderr: err.join('') };
}

async function serving(ws) {
  const daemon = createDaemon({ env: ws.env, notify: async () => {}, openSession: async () => ({ code: 0 }) });
  daemons.push(daemon);
  assert.equal((await daemon.open()).ok, true);
  return daemon.serve(mac ? {} : { isOwnPeer: async () => true });
}

function request(port, { method = 'GET', target, headers = {} }) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: target, agent: false, headers: { host: `127.0.0.1:${port}`, ...headers } }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => (text += chunk));
      res.on('end', () => resolve({ status: res.statusCode, text }));
    });
    req.on('error', reject);
    req.end();
  });
}

const good = ({ port, token }) => ({ origin: `http://127.0.0.1:${port}`, 'x-flightdeck-token': token, 'content-type': 'application/json' });
const get = async (server, target) => {
  const answer = await request(server.port, { target, headers: good(server) });
  return { status: answer.status, body: answer.status === 200 ? JSON.parse(answer.text) : null };
};
const repoNamed = (view, name) => view.repos.find((repo) => repo.name === name);

test('project view: a two-repo project shows git state and open, review and abandoned PRs', async () => {
  const gh = stubGh();
  gh.open('acme-api', [pr(1, { updatedAt: ago(2) }), pr(2, { isDraft: true, updatedAt: ago(30) })]);
  gh.search([{ ...pr(7, { title: 'Review me', updatedAt: ago(3), url: 'https://github.com/acme/acme-web/pull/7' }), repository: { nameWithOwner: 'acme/acme-web' } }]);
  const ws = await workspace({ gh });

  const cli = await fdeck(ws, ['project', 'show', 'Acme', '--json']);
  assert.equal(cli.code, 0);
  assert.equal(cli.lines.length, 1);
  const view = JSON.parse(cli.stdout);
  assert.equal(view.type, 'project-view');
  assert.deepEqual(view.repos.map((repo) => repo.name), ['acme-api', 'acme-web']);

  // The app reads what the command cached, and calls nothing itself.
  const before = gh.calls();
  const answer = await get(await serving(ws), '/api/project/Acme');
  assert.equal(answer.status, 200);
  assert.equal(gh.calls(), before);

  for (const seen of [view, answer.body]) {
    const api = repoNamed(seen, 'acme-api');
    assert.deepEqual([api.dirty, api.ahead, api.behind, api.head.branch], [true, 1, 0, 'main']);
    assert.deepEqual(api.pulls.open.map((p) => p.number), [1, 2]);
    assert.deepEqual(api.pulls.abandoned.map((p) => [p.number, p.author, p.isDraft]), [[2, 'octo-dev', true]]);
    assert.deepEqual(api.pulls.reviewRequested, []);
    assert.deepEqual(repoNamed(seen, 'acme-web').pulls.reviewRequested.map((p) => [p.number, p.repo]), [[7, 'acme-web']]);
  }

  const text = await fdeck(ws, ['project', 'show', 'Acme']);
  const sha = view.repos[0].head.sha;
  assert.equal(text.lines[0], 'Acme  configured · 2 repos · 1 roadmap · 0 sessions · 1 waiting');
  assert.equal(text.lines[1], `repo  acme-api  main ${sha}  dirty  ahead 1 behind 0  2 open, 0 review, 1 abandoned`);
  assert.match(text.lines[2], /^repo {2}acme-web {2}main [0-9a-f]{7} {2}clean {2}no upstream {2}0 open, 1 review, 0 abandoned$/);
  assert.match(text.lines[3], /^review {5}acme-web#7 {2}octo-dev {2}3d {2}Review me$/);
  assert.match(text.lines[4], /^abandoned {2}acme-api#2 {2}octo-dev {2}30d {2}draft {2}PR 2$/);
});

test('project view: the route passes the server\'s check and knows only indexed projects', async () => {
  const gh = stubGh();
  gh.open('acme-api', [pr(1)]);
  const ws = await workspace({ gh, sessions: true });
  const cli = JSON.parse((await fdeck(ws, ['project', 'show', 'Acme', '--json'])).stdout);
  assert.deepEqual(cli.sessions.map((session) => session.sessionId).sort(), ['acme-linked', 'acme-loose']);
  assert.deepEqual(cli.waits.map((item) => [item.type, item.kind, item.status, 'project' in item]),
    [['needs-you', 'session', 'permission', false], ['needs-you', 'task', 'blocked', false]]);
  assert.equal(cli.roadmaps.length, 1);
  const server = await serving(ws);
  const before = gh.calls();

  // Reads pass the check by host and site, like every read route; anything that is not a read needs the token too.
  const strangers = [{ host: `evil.example:${server.port}` }, { 'sec-fetch-site': 'cross-site' }];
  for (const headers of strangers) assert.equal((await request(server.port, { target: '/api/project/Acme', headers })).status, 403);
  const { 'x-flightdeck-token': token, ...noToken } = good(server);
  assert.equal((await request(server.port, { method: 'POST', target: '/api/project/Acme', headers: noToken })).status, 403);
  assert.equal((await request(server.port, { method: 'POST', target: '/api/project/Acme', headers: good(server) })).status, 405);
  assert.equal((await get(server, '/api/project/globex-none')).status, 404);
  assert.equal((await get(server, '/api/project/..%2F..')).status, 404);

  const { status, body } = await get(server, '/api/project/Acme');
  const board = (await get(server, '/api/board')).body;
  assert.equal(status, 200);
  assert.deepEqual(Object.keys(body), ['name', 'configured', 'repos', 'roadmaps', 'sessions', 'waits']);
  assert.ok(body.roadmaps.length && body.waits.length, 'a non-empty comparison');
  assert.deepEqual(body.roadmaps, board.cards.filter((card) => card.project === 'Acme'));
  assert.deepEqual(body.waits, board.needsYou.filter((item) => item.project === 'Acme'));
  assert.deepEqual(body.sessions.map((session) => session.sessionId).sort(), ['acme-linked', 'acme-loose']);
  assert.deepEqual(body.sessions, [...board.cards.filter((card) => card.project === 'Acme').flatMap((card) => card.sessions),
    ...board.loose.filter((session) => session.project === 'Acme')]);
  assert.equal(gh.calls(), before);
});

test('project view: the repo answer carries its project', async () => {
  const ws = await workspace();
  const { body } = await get(await serving(ws), '/api/repos/acme-api');
  assert.equal(body.project, 'Acme');
});

test('project view: a detected project has configured false and null pulls', async () => {
  const gh = stubGh();
  const ws = await workspace({ gh, projects: {}, roadmap: false });
  const view = JSON.parse((await fdeck(ws, ['project', 'show', 'acme-api', '--json'])).stdout);
  assert.equal(view.configured, false);
  assert.deepEqual(view.repos.map((repo) => repo.name), ['acme-api']);
  assert.deepEqual([view.repos[0].dirty, view.repos[0].ahead], [true, 1]);
  assert.deepEqual(view.repos[0].pulls, { open: null, reviewRequested: null, abandoned: null });
  assert.equal(gh.calls(), '');

  const text = await fdeck(ws, ['project', 'show', 'acme-api']);
  assert.match(text.lines[0], /^acme-api {2}not configured: PRs are read only for projects in config.json · 1 repo/);
  assert.match(text.lines[1], /PRs unknown$/);
});

test('project view: text output is one line per item and stops at ten', async () => {
  const names = Array.from({ length: 12 }, (_, at) => `many-${String(at).padStart(2, '0')}`);
  const ws = await workspace({ names, projects: { Many: ['many-*'] } });
  const capped = await fdeck(ws, ['project', 'show', 'Many']);
  assert.equal(capped.code, 0);
  assert.equal(capped.lines.length, 10);
  assert.equal(capped.lines.at(-1), '… 4 more: fdeck project show Many --all');
  assert.equal((await fdeck(ws, ['project', 'show', 'Many', '--all'])).lines.length, 13);
});

test('project view: no name is a usage error and an unknown name exits 3', async () => {
  const ws = await workspace();
  const none = await fdeck(ws, ['project', 'show']);
  assert.equal(none.code, 2);
  assert.match(none.stderr, /usage: fdeck project .*show <name>/);
  const unknown = await fdeck(ws, ['project', 'show', 'globex-none']);
  assert.equal(unknown.code, 3);
  assert.match(unknown.stderr, /^fdeck: no project "globex-none" in the index$/m);
});

test('project view: gh or git unavailable gives null fields', async () => {
  // The app on an empty cache: every pull field unknown, the rest filled.
  const empty = await workspace();
  const cold = (await get(await serving(empty), '/api/project/Acme')).body;
  assert.equal(cold.repos.length, 2);
  assert.ok(cold.repos.every((repo) => ['open', 'reviewRequested', 'abandoned'].every((field) => repo.pulls[field] === null)));
  assert.equal(repoNamed(cold, 'acme-api').dirty, true);

  // The command with gh failing: null pulls, one gh line on stderr, exit 0.
  const down = stubGh();
  down.breakAll();
  const ws = await workspace({ gh: down, roadmap: false });
  const failed = await fdeck(ws, ['project', 'show', 'Acme', '--json']);
  assert.equal(failed.code, 0);
  assert.deepEqual(JSON.parse(failed.stdout).repos.map((repo) => repo.pulls.open), [null, null]);
  assert.equal(failed.stderr.split('\n').filter((line) => line.startsWith('fdeck: gh:')).length, 1);

  // A repo folder removed after the index: its git state is unknown, the other repo is still read.
  fs.rmSync(path.join(ws.root, 'acme-api'), { recursive: true, force: true });
  const gone = JSON.parse((await fdeck(ws, ['project', 'show', 'Acme', '--json'])).stdout);
  const lost = repoNamed(gone, 'acme-api');
  assert.deepEqual([lost.head, lost.dirty, lost.ahead, lost.behind], [null, null, null, null]);
  assert.equal(repoNamed(gone, 'acme-web').dirty, false);
});

test('project view: repoState reads a detached head, no upstream and no repository', async () => {
  const dir = tempDir();
  const repo = repository(path.join(dir, 'fresh'));
  assert.deepEqual(await repoState(repo.dir), { head: { branch: 'main', sha: null }, dirty: false, ahead: null, behind: null });
  const sha = repo.commit();
  repo.git('checkout', '-q', '--detach');
  assert.deepEqual(await repoState(repo.dir), { head: { branch: null, sha: sha.slice(0, 7) }, dirty: false, ahead: null, behind: null });
  assert.deepEqual(await repoState(path.join(dir, 'nowhere')), { head: null, dirty: null, ahead: null, behind: null });
});
