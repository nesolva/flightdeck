// Closing a task (T-08): the cleanup guards, and a close doing what its dry run listed. Every repo, remote and
// worktree here is made by the test in a temp folder; `gh` is a script that prints synthetic pull requests.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { after, before, test } from 'node:test';
import { main } from '../src/cli/_main.mjs';
import { createDaemon } from '../src/daemon/daemon.mjs';
import { runHook } from '../src/hooks/run.mjs';
import { readIndex } from '../src/cli/_index.mjs';
import { closeTarget } from '../src/cleanup/run.mjs';
import { planClose } from '../src/cleanup/plan.mjs';
import { peek, put } from '../src/collect/cache.mjs';
import { repoRows } from '../src/collect/signals.mjs';
import { openIndex } from '../src/index/db.mjs';
import { closeSession } from '../src/cleanup/closed.mjs';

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
after(() => temps.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true })));

const write = (file, content) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
};
const git = (dir, ...args) => execFileSync(GIT, ['-C', dir, ...args], { env: GIT_ENV, stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
const hasRef = (dir, ref) => {
  try {
    git(dir, 'rev-parse', '--verify', '--quiet', ref);
    return true;
  } catch {
    return false;
  }
};

const TASKS = {
  'T-01': ['Dirty worktree', 'feat/dirty'],
  'T-02': ['Unpushed commits', 'feat/unpushed'],
  'T-03': ['Open pull request', 'feat/open'],
  'T-04': ['Closed pull request', 'feat/closed'],
  'T-05': ['Build dir not ignored', 'feat/build'],
  'T-06': ['Outside the roots by a symlink', 'feat/escape'],
  'T-07': ['Done', 'feat/done'],
  'T-08': ['Squash merged here', 'feat/squash'],
  'T-09': ['Outside the roots', 'feat/outside'],
  'T-10': ['Remote already deleted', 'feat/gone'],
  'T-11': ['Worker branch merged', 'feat/planned'],
  'T-12': ['Worker branch not merged', 'feat/planned-too'],
};

// The host names a worker's branch itself, so it is not the one the task file planned: the Result says which it was.
const WORKER = { 'T-11': 'claude/merged-1a2b3c', 'T-12': 'claude/pending-4d5e6f' };
const result = (branch) => `\n## Result\n\n**Branch to integrate:** \`${branch}\` (worktree \`.claude/worktrees/${branch.split('/')[1]}\`) · **Head:** \`abc1234\`, supersedes \`feat/open\`.\n`;

const pull = (number, branch, state, headRefOid) => ({
  number, headRefName: branch, headRefOid, baseRefName: 'main', title: `PR ${number}`, body: '', state, isDraft: false,
  mergedAt: null, updatedAt: new Date().toISOString(), url: `https://github.com/acme/acme-api/pull/${number}`,
  reviewDecision: '', statusCheckRollup: [],
});

// acme-api: a main checkout on main pushed to a bare origin, one worktree per task, each in the state its title
// says. acme-web: a main checkout that has its task's branch checked out.
let ws;
before(async () => {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fdeck-close-')));
  temps.push(base);
  const root = path.join(base, 'projects');
  const origin = path.join(base, 'origin.git');
  const api = path.join(root, 'acme-api');
  const trees = path.join(api, '.claude', 'worktrees');
  git(base, 'init', '-q', '--bare', '-b', 'main', origin);
  fs.mkdirSync(api, { recursive: true });
  git(api, 'init', '-q', '-b', 'main');
  git(api, 'remote', 'add', 'origin', origin);
  const rows = Object.entries(TASKS).map(([id, [title]]) => `| [${id}](tasks/${id}.md) ${title} | acme-api | ${['T-07', 'T-10'].includes(id) ? 'merged' : 'in progress'} | |`);
  write(path.join(api, 'docs', 'plan', 'ROADMAP.md'), `# Checkout: roadmap\n\n## Phases and tasks\n| Task | Repo | Status | PR |\n|---|---|---|---|\n${rows.join('\n')}\n`);
  for (const [id, [title, branch]] of Object.entries(TASKS)) {
    const into = id === 'T-10' ? 'release/p1' : 'main';
    write(path.join(api, 'docs', 'plan', 'tasks', `${id}.md`), `# ${id}: ${title}\n\n- **Branch:** ${branch} · **Base branch:** ${into}\n${WORKER[id] ? result(WORKER[id]) : ''}`);
  }
  write(path.join(api, '.gitignore'), 'node_modules/\n.claude/\n');
  git(api, 'add', '.');
  git(api, 'commit', '-q', '-m', 'start');
  git(api, 'push', '-q', 'origin', 'main');

  const worktree = (branch, where = path.join(trees, branch.split('/')[1])) => {
    git(api, 'worktree', 'add', '-q', '-b', branch, where);
    write(path.join(where, `${branch.split('/')[1]}.txt`), `${branch}\n`);
    git(where, 'add', '.');
    git(where, 'commit', '-q', '-m', branch);
    return where;
  };
  const tips = {};
  const done = worktree('feat/done');
  git(done, 'push', '-q', 'origin', 'feat/done');
  write(path.join(done, 'node_modules', 'pkg', 'index.js'), 'x'.repeat(64 * 1024));
  git(api, 'merge', '-q', '--no-ff', '-m', 'merge done', 'feat/done');
  git(api, 'push', '-q', 'origin', 'main');
  tips.done = git(api, 'rev-parse', 'feat/done');

  write(path.join(worktree('feat/dirty'), 'dirty.txt'), 'changed\n');
  worktree('feat/unpushed');
  git(worktree('feat/open'), 'push', '-q', 'origin', 'feat/open');
  tips.open = git(api, 'rev-parse', 'feat/open');
  git(worktree('feat/closed'), 'push', '-q', 'origin', 'feat/closed');
  tips.closed = git(api, 'rev-parse', 'feat/closed');
  const build = worktree('feat/build');
  git(build, 'push', '-q', 'origin', 'feat/build');
  write(path.join(build, 'dist', 'app.js'), 'built\n');
  // A worktree git still lists inside the roots whose folder became a symlink to a place outside them, and one
  // plainly outside. (git records the real path when it adds a worktree, so the symlink comes afterwards.)
  const escape = worktree('feat/escape');
  git(escape, 'push', '-q', 'origin', 'feat/escape');
  fs.renameSync(escape, path.join(base, 'elsewhere'));
  fs.symlinkSync(path.join(base, 'elsewhere'), escape);
  git(worktree('feat/outside', path.join(base, 'outside')), 'push', '-q', 'origin', 'feat/outside');
  // Squash-merged into main here and pushed nowhere, as a local integrate does.
  worktree('feat/squash');
  git(api, 'merge', '-q', '--squash', 'feat/squash');
  git(api, 'commit', '-q', '-m', 'squash');

  // T-10 merged into a release branch that has its own worktree, where its ship session sits; then GitHub deleted
  // its branch on merge, and nobody fetched since.
  const release = path.join(trees, 'release');
  git(api, 'worktree', 'add', '-q', '-b', 'release/p1', release);
  const gone = worktree('feat/gone');
  git(gone, 'push', '-q', 'origin', 'feat/gone');
  tips.gone = git(api, 'rev-parse', 'feat/gone');
  git(release, 'merge', '-q', '--no-ff', '-m', 'merge gone', 'feat/gone');
  git(api, 'merge', '-q', '--no-ff', '-m', 'release', 'release/p1');
  git(origin, 'update-ref', '-d', 'refs/heads/feat/gone');

  worktree(WORKER['T-11']);
  git(api, 'merge', '-q', '--no-ff', '-m', 'merge worker', WORKER['T-11']);
  worktree(WORKER['T-12']);

  const web = path.join(root, 'acme-web');
  fs.mkdirSync(web, { recursive: true });
  git(web, 'init', '-q', '-b', 'main');
  write(path.join(web, 'docs', 'plan', 'ROADMAP.md'), '# Web: roadmap\n\n## Phases and tasks\n| Task | Repo | Status | PR |\n|---|---|---|---|\n| [T-20](tasks/T-20.md) Home | acme-web | merged | |\n');
  write(path.join(web, 'docs', 'plan', 'tasks', 'T-20.md'), '# T-20: Home\n\n- **Branch:** feat/home\n');
  git(web, 'add', '.');
  git(web, 'commit', '-q', '-m', 'start');
  git(web, 'checkout', '-q', '-b', 'feat/home');

  const bin = path.join(base, 'bin');
  write(path.join(bin, 'pulls.json'), JSON.stringify([
    pull(3, 'feat/open', 'OPEN', tips.open), pull(4, 'feat/closed', 'CLOSED', tips.closed), pull(7, 'feat/done', 'MERGED', tips.done),
    { ...pull(10, 'feat/gone', 'MERGED', tips.gone), baseRefName: 'release/p1' },
  ]));
  write(path.join(bin, 'gh'), `#!/bin/sh\n/bin/cat '${bin}/pulls.json'\n`);
  fs.chmodSync(path.join(bin, 'gh'), 0o755);
  const home = path.join(base, 'home');
  write(path.join(home, 'config.json'), JSON.stringify({ roots: [root] }));
  const env = { ...GIT_ENV, FLIGHTDECK_HOME: home, FLIGHTDECK_DESKTOP_SESSIONS: path.join(base, 'desktop'), PATH: `${bin}:${path.dirname(GIT)}:/usr/bin:/bin` };
  ws = { base, root, api, web, origin, trees, home, env, done, gone, release };
  // The agent that did T-07, in its worktree, and T-10's ship session in the release worktree, both waiting.
  for (const [n, cwd, title] of [['7', done, 'T-07 Done'], ['a', release, 'T-10 Remote already deleted']]) {
    for (const event of ['UserPromptSubmit', 'Stop']) await hook(event, `0b0b0b0b-0000-4000-8000-00000000000${n}`, cwd, title);
  }
  // A hook that refuses every push: closing must not run the repo's own code, so the remote deletes below still go.
  write(path.join(api, '.git', 'hooks', 'pre-push'), '#!/bin/sh\nexit 1\n');
  fs.chmodSync(path.join(api, '.git', 'hooks', 'pre-push'), 0o755);
  assert.equal(await fdeck('reindex'), 0);
});

async function hook(event, id, cwd, title, env = ws.env) {
  await runHook(['claude', event], { env, stdin: Readable.from([JSON.stringify({
    session_id: id, cwd, hook_event_name: event, prompt_id: 'p-1', session_title: title, transcript_path: path.join(os.tmpdir(), 't.jsonl'),
    ...(event === 'Stop' ? { stop_hook_active: false, background_tasks: [], session_crons: [], last_assistant_message: 'Merged.' } : {}),
  })]) });
}

async function fdeck(...argv) {
  let out = '';
  const code = await main(argv, { env: ws.env, cwd: ws.base, stdout: { write: (s) => (out += s) }, stderr: { write() {} } });
  ws.out = out;
  return code;
}

async function plan(id, ...flags) {
  await fdeck('close', id, '--json', ...flags);
  const lines = ws.out.trim().split('\n').map((line) => JSON.parse(line));
  return { items: lines.filter((l) => l.type === 'item'), summary: lines.find((l) => l.type === 'close') };
}

const why = (p, kind) => p.items.filter((i) => i.kind === kind && i.action === 'keep').map((i) => i.reason);
const goes = (p, kind) => p.items.filter((i) => i.kind === kind && i.action === 'remove').map((i) => i.name ?? path.basename(i.path));

test('close refuses what the guards protect, says why, and touches nothing', async () => {
  const before = git(ws.api, 'worktree', 'list', '--porcelain');

  const mainCheckout = await plan('T-20', '--dry-run');
  assert.deepEqual([why(mainCheckout, 'worktree'), why(mainCheckout, 'branch')], [['main-checkout'], ['main-checkout']]);
  assert.deepEqual(why(await plan('T-01', '--dry-run'), 'worktree'), ['dirty']);
  const unpushed = await plan('T-02', '--dry-run');
  assert.deepEqual([why(unpushed, 'worktree'), goes(unpushed, 'worktree')], [['unpushed'], []]);
  // Pushed and clean, so its worktree may go, but its branch is not merged and its pull request is open.
  const open = await plan('T-03', '--dry-run');
  assert.deepEqual([goes(open, 'worktree'), why(open, 'branch'), why(open, 'remote')], [['open'], ['unmerged'], ['no-merged-pr']]);
  // A closed pull request lets the local branch go; only a merged one lets the remote go.
  const closed = await plan('T-04', '--dry-run');
  assert.deepEqual([goes(closed, 'branch'), why(closed, 'remote')], [['feat/closed'], ['no-merged-pr']]);
  const build = await plan('T-05', '--dry-run');
  assert.deepEqual([why(build, 'build'), why(build, 'worktree')], [['not-ignored'], ['dirty']]);
  for (const id of ['T-06', 'T-09']) {
    const outside = await plan(id, '--dry-run');
    assert.deepEqual([why(outside, 'worktree'), goes(outside, 'worktree')], [['outside-roots'], []], id);
  }
  // A branch closes in one repo: the one fdeck runs in, or --repo.
  assert.equal(await fdeck('close', 'feat/open', '--dry-run'), 2);
  const branch = await plan('feat/open', '--dry-run', '--repo', 'acme-api');
  assert.deepEqual([goes(branch, 'worktree'), why(branch, 'branch')], [['open'], ['unmerged']]);
  // A squash merge into main counts as merged, though no remote has its commits.
  const squash = await plan('T-08', '--dry-run');
  assert.deepEqual([goes(squash, 'worktree'), goes(squash, 'branch')], [['squash'], ['feat/squash']]);

  assert.equal(git(ws.api, 'worktree', 'list', '--porcelain'), before);
  assert.equal(fs.readFileSync(path.join(ws.trees, 'dirty', 'dirty.txt'), 'utf8'), 'changed\n');
  assert.ok(fs.existsSync(path.join(ws.trees, 'build', 'dist', 'app.js')));
});

test('the branch the Result says the worker used belongs to the task, under the same guards', async () => {
  const merged = await plan('T-11', '--dry-run');
  assert.deepEqual([goes(merged, 'worktree'), goes(merged, 'branch')], [['merged-1a2b3c'], [WORKER['T-11']]]);
  const pending = await plan('T-12', '--dry-run');
  assert.deepEqual([why(pending, 'worktree'), why(pending, 'branch')], [['unpushed'], ['checked-out']]);
  assert.equal(pending.summary.removing, 0);
});

const request = (port, token, body) => new Promise((resolve, reject) => {
  const req = http.request({
    host: '127.0.0.1', port, method: 'POST', path: '/api/close', agent: false,
    headers: { host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}`, 'x-flightdeck-token': token, 'content-type': 'application/json' },
  }, (res) => {
    let text = '';
    res.on('data', (chunk) => (text += chunk));
    res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(text) }));
  });
  req.on('error', reject);
  req.end(JSON.stringify(body));
});

// A local integrate in a repo with no remote leaves no pull request to go by: what landed in main is the evidence.
test('--merged lists, with no pull request, the tasks whose branch is in main and not yet cleaned up', async () => {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fdeck-local-')));
  temps.push(base);
  const repo = path.join(base, 'projects', 'acme-local');
  fs.mkdirSync(repo, { recursive: true });
  git(repo, 'init', '-q', '-b', 'main');
  const branches = { 'T-30': 'claude/squashed-1a2b3c', 'T-31': 'claude/pending-4d5e6f', 'T-32': 'claude/no-worktree-7a8b9c' };
  const rows = Object.keys(branches).map((id) => `| [${id}](tasks/${id}.md) Work | acme-local | in progress | |`);
  write(path.join(repo, 'docs', 'plan', 'ROADMAP.md'), `# Local: roadmap\n\n## Phases and tasks\n| Task | Repo | Status | PR |\n|---|---|---|---|\n${rows.join('\n')}\n`);
  for (const [id, branch] of Object.entries(branches)) {
    write(path.join(repo, 'docs', 'plan', 'tasks', `${id}.md`), `# ${id}: Work\n\n- **Branch:** feat/planned-${id}\n${result(branch)}`);
  }
  write(path.join(repo, '.gitignore'), '.claude/\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'start');
  const where = (branch) => path.join(repo, '.claude', 'worktrees', branch.split('/')[1]);
  for (const branch of Object.values(branches)) {
    git(repo, 'worktree', 'add', '-q', '-b', branch, where(branch));
    write(path.join(where(branch), `${branch.split('/')[1]}.txt`), `${branch}\n`);
    git(where(branch), 'add', '.');
    git(where(branch), 'commit', '-q', '-m', branch);
  }
  for (const id of ['T-30', 'T-32']) {
    git(repo, 'merge', '-q', '--squash', branches[id]);
    git(repo, 'commit', '-q', '-m', `squash ${id}`);
  }
  git(repo, 'worktree', 'remove', where(branches['T-32']));

  const home = path.join(base, 'home');
  write(path.join(home, 'config.json'), JSON.stringify({ roots: [path.join(base, 'projects')] }));
  const env = { ...ws.env, FLIGHTDECK_HOME: home };
  let out = '';
  const io = { env, cwd: base, stdout: { write: (s) => (out += s) }, stderr: { write() {} } };
  assert.equal(await main(['reindex'], io), 0);
  out = '';
  assert.equal(await main(['close', '--merged', '--json'], io), 0);
  const lines = out.trim().split('\n').map((line) => JSON.parse(line));
  assert.deepEqual(lines.filter((l) => l.type === 'close').map((l) => [l.task, l.dryRun, l.removing]),
    [['acme-local/plan:T-30', true, 2], ['acme-local/plan:T-32', true, 1]]);
  assert.ok(fs.existsSync(where(branches['T-30'])) && hasRef(repo, `refs/heads/${branches['T-32']}`));
});

test('the app runs a close only for the plan the user saw', async () => {
  const daemon = createDaemon({ env: ws.env, notify: async () => {} });
  assert.equal((await daemon.open()).ok, true);
  try {
    const server = await daemon.serve();
    const board = await (await fetch(`${server.url}api/tasks/T-03`)).json();
    const seen = await request(server.port, server.token, { id: board.id, dryRun: true });
    assert.equal(seen.status, 200);
    // Something moved since the dry run: nothing is run, and the new plan comes back.
    git(path.join(ws.trees, 'open'), 'commit', '-q', '--allow-empty', '-m', 'more');
    git(path.join(ws.trees, 'open'), 'push', '-q', '--no-verify', 'origin', 'feat/open');
    const stale = await request(server.port, server.token, { id: board.id, dryRun: false, plan: seen.body.plan.fingerprint });
    assert.equal(stale.status, 200);
    assert.equal(stale.body.changed, true);
    assert.notEqual(stale.body.plan.fingerprint, seen.body.plan.fingerprint);
    assert.ok(fs.existsSync(path.join(ws.trees, 'open', 'open.txt')));
    // The same for a whole repo: the body names the repo, a run without a plan is refused, and a plan that is not the
    // one it works out now runs nothing.
    const repoDry = await request(server.port, server.token, { repo: 'acme-api', dryRun: true });
    assert.deepEqual([repoDry.status, repoDry.body.plan.label], [200, 'acme-api']);
    assert.equal((await request(server.port, server.token, { repo: 'acme-api', dryRun: false })).status, 400);
    assert.equal((await request(server.port, server.token, { repo: 'acme-api', id: board.id, dryRun: true })).status, 400);
    const repoStale = await request(server.port, server.token, { repo: 'acme-api', dryRun: false, plan: 'not-the-plan' });
    assert.deepEqual([repoStale.status, repoStale.body.changed], [200, true]);
    assert.ok(fs.existsSync(path.join(ws.trees, 'open', 'open.txt')));
  } finally {
    await daemon.stop();
  }
});

test('a close does what its dry run listed, nothing else, and says how much it freed', async () => {
  const dry = await plan('T-07', '--dry-run');
  const mainBefore = git(ws.api, 'rev-parse', 'main');
  const others = fs.readdirSync(ws.trees).filter((name) => name !== 'done');
  const key = (i) => [i.kind, i.path ?? null, i.name ?? null, i.sessionId ?? null].join(' ');
  assert.deepEqual(dry.items.filter((i) => i.action === 'remove').map((i) => i.kind), ['build', 'worktree', 'branch', 'remote', 'session']);

  // --merged finds it and, without --yes, only lists it, with T-10 (a merged pull request too) and the tasks whose
  // branch is in main: T-20's is checked out in the main checkout, so everything of it is kept.
  assert.equal(await fdeck('close', '--merged', '--json'), 0);
  assert.deepEqual(ws.out.trim().split('\n').map((l) => JSON.parse(l)).filter((l) => l.type === 'close').map((l) => [l.task, l.dryRun]),
    ['acme-api/plan:T-07', 'acme-api/plan:T-08', 'acme-api/plan:T-10', 'acme-api/plan:T-11', 'acme-web/plan:T-20'].map((t) => [t, true]));
  assert.ok(fs.existsSync(ws.done));

  const run = await plan('T-07');
  assert.equal(run.summary.ok, true);
  const done = run.items.filter((i) => i.action === 'remove');
  assert.deepEqual(done.map(key), dry.items.filter((i) => i.action === 'remove').map(key));
  assert.ok(done.every((i) => i.status === 'done'));
  assert.ok(run.summary.freed >= 64 * 1024);
  assert.equal(run.summary.freed, dry.summary.bytes);

  // What it listed is gone, here and on origin; everything else is where it was.
  assert.equal(fs.existsSync(ws.done), false);
  assert.equal(hasRef(ws.api, 'refs/heads/feat/done'), false);
  assert.equal(hasRef(ws.origin, 'refs/heads/feat/done'), false);
  assert.equal(git(ws.api, 'rev-parse', 'main'), mainBefore);
  assert.deepEqual(fs.readdirSync(ws.trees).filter((name) => name !== 'done'), others);
  assert.ok(hasRef(ws.origin, 'refs/heads/feat/open') && hasRef(ws.api, 'refs/heads/feat/dirty'));

  // Its session leaves the board, and is listed for an agent to archive in the app.
  await fdeck('sessions', '--all', '--json');
  assert.equal(ws.out.includes('0b0b0b0b-0000-4000-8000-000000000007'), false);
  assert.equal(await fdeck('closed', '--json'), 0);
  assert.deepEqual(JSON.parse(ws.out).sessionId, '0b0b0b0b-0000-4000-8000-000000000007');

  // Ending later does not bring it back: the app still shows it until it is archived.
  await hook('SessionEnd', '0b0b0b0b-0000-4000-8000-000000000007', ws.done, 'T-07 Done');
  await fdeck('closed', '--json');
  assert.ok(ws.out.includes('0b0b0b0b-0000-4000-8000-000000000007'));

  // Closing it again finds nothing.
  assert.equal(await fdeck('close', 'T-07'), 3);
});

test('the branch a task merged into stays, with its worktree, and a remote already deleted is no failure', async () => {
  const dry = await plan('T-10', '--dry-run');
  assert.deepEqual(dry.items.filter((i) => i.action === 'keep' && i.reason === 'base-branch').map((i) => i.kind).sort(), ['branch', 'worktree']);
  const run = await plan('T-10');
  assert.equal(run.summary.ok, true);
  assert.deepEqual(run.items.filter((i) => i.action === 'remove').map((i) => i.kind), ['worktree', 'branch', 'remote', 'session']);
  assert.equal(fs.existsSync(ws.gone), false);
  assert.equal(hasRef(ws.api, 'refs/remotes/origin/feat/gone'), false);
  assert.ok(fs.existsSync(ws.release) && hasRef(ws.api, 'refs/heads/release/p1'));
});

// A repo with no remote and one worktree per task, each on its own branch: `how` is how its work reached main.
async function local(tasks) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fdeck-local-')));
  temps.push(base);
  const repo = path.join(base, 'projects', 'acme-local');
  fs.mkdirSync(repo, { recursive: true });
  git(repo, 'init', '-q', '-b', 'main');
  const rows = Object.keys(tasks).map((id) => `| [${id}](tasks/${id}.md) Work | acme-local | in progress | |`);
  write(path.join(repo, 'docs', 'plan', 'ROADMAP.md'), `# Local: roadmap\n\n## Phases and tasks\n| Task | Repo | Status | PR |\n|---|---|---|---|\n${rows.join('\n')}\n`);
  for (const [id, { branch }] of Object.entries(tasks)) write(path.join(repo, 'docs', 'plan', 'tasks', `${id}.md`), `# ${id}: Work\n\n- **Branch:** ${branch}\n`);
  write(path.join(repo, '.gitignore'), '.claude/\n.env\nscratch/\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'start');
  const where = {};
  for (const [id, { branch, how }] of Object.entries(tasks)) {
    where[id] = path.join(repo, '.claude', 'worktrees', id);
    git(repo, 'worktree', 'add', '-q', '-b', branch, where[id]);
    if (!how) continue;
    write(path.join(where[id], `${id}.txt`), 'work\n');
    git(where[id], 'add', '.');
    git(where[id], 'commit', '-q', '-m', id);
    if (how === 'squash') {
      git(repo, 'merge', '-q', '--squash', branch);
      git(repo, 'commit', '-q', '-m', `squash ${id}`);
    } else git(repo, 'merge', '-q', '--ff-only', branch);
  }
  const home = path.join(base, 'home');
  write(path.join(home, 'config.json'), JSON.stringify({ roots: [path.join(base, 'projects')] }));
  const env = { ...ws.env, FLIGHTDECK_HOME: home };
  const run = async (...argv) => {
    let out = '';
    const code = await main(argv, { env, cwd: base, stdout: { write: (s) => (out += s) }, stderr: { write() {} } });
    return { code, lines: out.trim().split('\n').filter((line) => line.startsWith('{')).map((line) => JSON.parse(line)) };
  };
  assert.equal((await run('reindex')).code, 0);
  return { repo, where, env, run };
}

test('a close given the fingerprint of its dry run refuses, and removes nothing, when the plan has changed since', async () => {
  const sc = await local({ 'T-45': { branch: 'feat/fp-one', how: 'squash' }, 'T-46': { branch: 'feat/fp-two', how: 'squash' } });
  const fingerprint = async (...argv) => (await sc.run('close', ...argv, '--dry-run', '--json')).lines.find((l) => l.type === 'close').fingerprint;

  const one = await fingerprint('T-45');
  write(path.join(sc.where['T-45'], '.env'), 'TOKEN=local\n');
  assert.equal((await sc.run('close', 'T-45', '--fingerprint', one)).code, 1);
  assert.ok(fs.existsSync(path.join(sc.where['T-45'], '.env')), 'nothing was removed');
  assert.equal((await sc.run('close', 'T-45', '--fingerprint', await fingerprint('T-45'))).code, 0);
  assert.equal(fs.existsSync(sc.where['T-45']), false, 'the plan the user saw runs');

  const merged = (await sc.run('close', '--merged', '--json')).lines.find((l) => l.type === 'merged').fingerprint;
  write(path.join(sc.where['T-46'], '.env'), 'TOKEN=local\n');
  assert.equal((await sc.run('close', '--merged', '--yes', '--fingerprint', merged)).code, 1);
  assert.ok(fs.existsSync(sc.where['T-46']), 'nothing was removed');
  const now = (await sc.run('close', '--merged', '--json')).lines.find((l) => l.type === 'merged').fingerprint;
  assert.equal((await sc.run('close', '--merged', '--yes', '--fingerprint', now)).code, 0);
  assert.equal(fs.existsSync(sc.where['T-46']), false);
});

test('a merged but stale pull request never deletes anything: gh down plans as if it had never answered', async () => {
  const sc = await local({ 'T-55': { branch: 'feat/stale-merged' } });
  const where = sc.where['T-55'];
  write(path.join(where, 'work.txt'), 'work\n');
  git(where, 'add', '.');
  git(where, 'commit', '-q', '-m', 'work');
  const tip = git(where, 'rev-parse', 'HEAD');
  const base = path.dirname(path.dirname(sc.repo));
  const origin = path.join(base, 'origin.git');
  git(base, 'init', '-q', '--bare', '-b', 'main', origin);
  git(sc.repo, 'remote', 'add', 'origin', origin);
  git(sc.repo, 'push', '-q', 'origin', 'main', 'feat/stale-merged');
  const bin = path.join(base, 'bin');
  write(path.join(bin, 'pulls.json'), JSON.stringify([pull(55, 'feat/stale-merged', 'MERGED', tip)]));
  write(path.join(bin, 'gh'), `#!/bin/sh\n[ -f '${bin}/broken' ] && exit 1\n/bin/cat '${bin}/pulls.json'\n`);
  fs.chmodSync(path.join(bin, 'gh'), 0o755);
  sc.env.PATH = `${bin}:${path.dirname(GIT)}:/usr/bin:/bin`;
  assert.equal((await sc.run('reindex')).code, 0);
  const planned = async () => {
    const lines = (await sc.run('close', 'T-55', '--dry-run', '--json')).lines;
    const merged = (await sc.run('close', '--merged', '--json')).lines;
    return { lines, merged };
  };
  const reasons = ({ lines }) =>
    Object.fromEntries(lines.filter((l) => l.type === 'item').map((l) => [l.kind, l.action === 'keep' ? l.reason : 'remove']));

  assert.deepEqual(reasons(await planned()), { worktree: 'remove', branch: 'remove', remote: 'remove' });

  write(path.join(bin, 'broken'), '');
  const db = await openIndex(sc.env.FLIGHTDECK_HOME);
  db.exec("UPDATE cache SET fetched_at = fetched_at - 3600000 WHERE key LIKE 'gh:%'");
  const stale = await planned();
  // The merged pull request is still known, to be shown.
  assert.equal(db.prepare("SELECT count(*) AS n FROM cache WHERE last_value LIKE '%MERGED%'").get().n, 1);
  assert.deepEqual(reasons(stale), { worktree: 'remove', branch: 'pr-unknown', remote: 'pr-unknown' });
  db.exec('DELETE FROM cache');
  db.close();
  assert.deepEqual(stale, await planned());
});

test('an empty --fingerprint is a usage error, never a run without the guard', async () => {
  const sc = await local({ 'T-47': { branch: 'feat/fp-empty', how: 'squash' } });
  for (const argv of [['T-47'], ['--merged', '--yes'], ['--sweep', 'acme-local', '--yes']]) {
    for (const blank of ['', '  ']) assert.equal((await sc.run('close', ...argv, '--fingerprint', blank)).code, 2);
  }
  assert.equal((await sc.run('close', '--sweep', 'acme-local', '--yes')).code, 2);
  assert.ok(fs.existsSync(sc.where['T-47']), 'nothing was removed');
});

test('--merged --yes --fingerprint skips a task whose plan changed during the run and goes on with the rest', async () => {
  const sc = await local({ 'T-50': { branch: 'feat/shared', how: 'squash' }, 'T-51': { branch: 'feat/after', how: 'squash' } });
  // A second task on the branch of the first: closing the first removes what the second was going to close.
  const roadmap = path.join(sc.repo, 'docs', 'plan');
  fs.appendFileSync(path.join(roadmap, 'ROADMAP.md'), '| [T-49](tasks/T-49.md) Work | acme-local | in progress | |\n');
  write(path.join(roadmap, 'tasks', 'T-49.md'), '# T-49: Work\n\n- **Branch:** feat/shared\n');
  assert.equal((await sc.run('reindex')).code, 0);
  const listed = (await sc.run('close', '--merged', '--json')).lines.find((l) => l.type === 'merged');
  assert.equal(listed.tasks, 3);

  const run = await sc.run('close', '--merged', '--yes', '--fingerprint', listed.fingerprint, '--json');
  assert.equal(run.code, 1);
  const closes = run.lines.filter((l) => l.type === 'close');
  assert.equal(closes.length, 3, 'every task has its line');
  assert.deepEqual(closes.filter((l) => l.ok === false && l.skipped).length, 1, 'one was skipped, not closed');
  assert.equal(fs.existsSync(sc.where['T-50']), false);
  assert.equal(fs.existsSync(sc.where['T-51']), false, 'the rest of the list went on');
});

test('ignored files that appear after the dry run make the confirmed plan stale', async () => {
  const sc = await local({ 'T-40': { branch: 'feat/stale', how: 'squash' } });
  const daemon = createDaemon({ env: sc.env, notify: async () => {} });
  assert.equal((await daemon.open()).ok, true);
  try {
    const server = await daemon.serve();
    const board = await (await fetch(`${server.url}api/tasks/T-40`)).json();
    const seen = await request(server.port, server.token, { id: board.id, dryRun: true });
    assert.deepEqual(seen.body.plan.items.filter((i) => i.kind === 'worktree').map((i) => i.ignored), [[]]);
    write(path.join(sc.where['T-40'], '.env'), 'TOKEN=local\n');
    const stale = await request(server.port, server.token, { id: board.id, dryRun: false, plan: seen.body.plan.fingerprint });
    assert.equal(stale.body.changed, true);
    assert.deepEqual(stale.body.plan.items.filter((i) => i.kind === 'worktree').map((i) => i.ignored), [['.env']]);
    assert.ok(fs.existsSync(path.join(sc.where['T-40'], '.env')));
  } finally {
    await daemon.stop();
  }
});

test('a worktree that holds an ignored git repo stays, with the reason', async () => {
  const sc = await local({ 'T-41': { branch: 'feat/nested', how: 'squash' } });
  const nested = path.join(sc.where['T-41'], 'scratch', 'notes');
  fs.mkdirSync(nested, { recursive: true });
  git(nested, 'init', '-q', '-b', 'main');
  write(path.join(nested, 'draft.txt'), 'unpushed\n');
  git(nested, 'add', '.');
  git(nested, 'commit', '-q', '-m', 'draft');
  const { lines } = await sc.run('close', 'T-41', '--json');
  const kept = lines.filter((l) => l.type === 'item' && l.action === 'keep' && l.kind === 'worktree');
  assert.deepEqual(kept.map((l) => l.reason), ['ignored-repo']);
  assert.ok(fs.existsSync(path.join(nested, 'draft.txt')));
});

test('a worktree with no commits of its own stays, unless its commits were fast-forwarded into main', async () => {
  const sc = await local({ 'T-44': { branch: 'feat/caught-up' }, 'T-42': { branch: 'feat/fresh' }, 'T-43': { branch: 'feat/forwarded', how: 'ff' } });
  // Brought up to date with main, still nothing of its own.
  git(sc.where['T-44'], 'merge', '-q', '--ff-only', 'main');
  const { code, lines } = await sc.run('close', '--merged', '--yes', '--json');
  assert.equal(code, 0);
  const kept = lines.filter((l) => l.type === 'item' && l.action === 'keep' && l.kind === 'worktree');
  assert.deepEqual(kept.map((l) => [path.basename(l.path), l.reason]).sort(), [['T-42', 'no-own-commits'], ['T-44', 'no-own-commits']]);
  assert.ok(fs.existsSync(sc.where['T-44']));
  assert.ok(fs.existsSync(sc.where['T-42']));
  assert.ok(hasRef(sc.repo, 'refs/heads/feat/fresh'));
  assert.equal(fs.existsSync(sc.where['T-43']), false);
});

// ---- sweep: the whole of one repo -----------------------------------------------------------------------------------
// acme-sweep: a main checkout with build output of its own, and worktrees (under it) and branches in every state a sweep
// judges. Built once; the tests below go in order, the last one removes what the sweep lists.
let swept;
async function sweepFixture() {
  swept ??= await buildSweep();
  return swept;
}

// A fixture of its own, for a test that removes things the others look at.
async function buildSweep() {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fdeck-sweep-')));
  temps.push(base);
  const origin = path.join(base, 'origin.git');
  const repo = path.join(base, 'projects', 'acme-sweep');
  const trees = path.join(repo, '.claude', 'worktrees');
  git(base, 'init', '-q', '--bare', '-b', 'main', origin);
  fs.mkdirSync(repo, { recursive: true });
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'remote', 'add', 'origin', origin);
  write(path.join(repo, 'docs', 'plan', 'ROADMAP.md'), [
    '# Sweep: roadmap', '', '## Phases and tasks', '<!-- release: release/acme-p2 · PR #9 -->', '| Task | Repo | Status | PR |', '|---|---|---|---|',
    '| [T-01](tasks/T-01.md) Open row | acme-sweep | in progress | |', '| [T-02](tasks/T-02.md) Closed row | acme-sweep | merged | |', '',
  ].join('\n'));
  write(path.join(repo, 'docs', 'plan', 'tasks', 'T-01.md'), '# T-01: Open row\n\n- **Branch:** feat/rolling · **Base branch:** release/acme-p1\n');
  write(path.join(repo, 'docs', 'plan', 'tasks', 'T-02.md'), '# T-02: Closed row\n\n- **Branch:** feat/rolled · **Base branch:** release/acme-old\n');
  write(path.join(repo, '.gitignore'), 'node_modules/\ndist/\n.claude/\n');
  write(path.join(repo, 'src', 'app.txt'), 'app\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'start');
  const push = (...refs) => git(repo, 'push', '-q', 'origin', ...refs);
  push('main');

  // A branch already in main, with a commit of its own, and nothing else on it.
  const inMain = (name) => {
    git(repo, 'checkout', '-q', '-b', name);
    write(path.join(repo, `${name.replace('/', '-')}.txt`), `${name}\n`);
    git(repo, 'add', '.');
    git(repo, 'commit', '-q', '-m', name);
    git(repo, 'checkout', '-q', 'main');
    git(repo, 'merge', '-q', '--ff-only', name);
  };
  for (const name of ['release/acme-p1', 'release/acme-p2', 'release/acme-old', 'feat/stack-base']) inMain(name);
  push('main', 'release/acme-p1');

  const tree = (name, branch, { commit = true, merge = false } = {}) => {
    const where = path.join(trees, name);
    git(repo, 'worktree', 'add', '-q', '-b', branch, where);
    if (commit) {
      write(path.join(where, `${name}.txt`), `${name}\n`);
      git(where, 'add', '.');
      git(where, 'commit', '-q', '-m', name);
      git(where, 'push', '-q', 'origin', branch);
    }
    write(path.join(where, 'node_modules', 'pkg', 'index.js'), 'x'.repeat(32 * 1024));
    if (merge) git(repo, 'merge', '-q', '--no-ff', '-m', `merge ${name}`, branch);
    return where;
  };
  const where = {
    merged: tree('merged', 'feat/merged', { merge: true }), sess: tree('sess', 'feat/sess', { merge: true }),
    dirty: tree('dirty', 'feat/dirty', { merge: true }), open: tree('open', 'feat/open'), closed: tree('closed', 'feat/closed'),
    stale: tree('stale', 'feat/stale'), fresh: tree('fresh', 'feat/fresh', { commit: false }),
  };
  write(path.join(where.dirty, 'changed.txt'), 'changed\n');
  where.detached = path.join(trees, 'detached');
  git(repo, 'worktree', 'add', '-q', '--detach', where.detached);
  write(path.join(where.detached, 'node_modules', 'pkg', 'index.js'), 'x\n');
  push('main');
  // Branches with no worktree, with a commit of their own that main lacks (a commit that changes nothing would count as
  // merged), and one made at main's tip.
  const lone = (name) => {
    const where = path.join(base, 'lone');
    git(repo, 'worktree', 'add', '-q', '-b', name, where);
    write(path.join(where, `${name.replace('/', '-')}.txt`), `${name}\n`);
    git(where, 'add', '.');
    git(where, 'commit', '-q', '-m', name);
    const sha = git(where, 'rev-parse', 'HEAD');
    git(repo, 'worktree', 'remove', where);
    return sha;
  };
  const tips = { closed: lone('feat/lone-closed'), old: lone('feat/lone-old'), over: git(repo, 'rev-parse', 'main') };
  git(repo, 'branch', 'feat/lone-fresh', 'main');
  // Build output of the main checkout, a build-like folder git does not ignore, and a file of the user's.
  write(path.join(repo, 'node_modules', 'pkg', 'index.js'), 'x'.repeat(64 * 1024));
  write(path.join(repo, 'dist', 'app.js'), 'built\n');
  write(path.join(repo, 'build', 'old.txt'), 'not ignored\n');
  write(path.join(repo, 'notes.txt'), 'mine\n');

  const tip = (branch) => git(repo, 'rev-parse', branch);
  const bin = path.join(base, 'bin');
  const pr = (n, branch, state, oid, into = 'main') => ({ ...pull(n, branch, state, oid), baseRefName: into });
  write(path.join(bin, 'pulls.json'), JSON.stringify([
    pr(1, 'feat/merged', 'MERGED', tip('feat/merged')), pr(2, 'feat/open', 'OPEN', tip('feat/open')), pr(3, 'feat/closed', 'CLOSED', tip('feat/closed')),
    pr(4, 'feat/lone-closed', 'CLOSED', tips.closed), pr(5, 'release/acme-p1', 'MERGED', tip('release/acme-p1')),
    pr(6, 'feat/over', 'OPEN', tips.over, 'feat/stack-base'),
  ]));
  write(path.join(bin, 'gh'), `#!/bin/sh\n[ -f '${bin}/broken' ] && exit 1\n/bin/cat '${bin}/pulls.json'\n`);
  fs.chmodSync(path.join(bin, 'gh'), 0o755);
  const home = path.join(base, 'home');
  write(path.join(home, 'config.json'), JSON.stringify({ roots: [path.join(base, 'projects')] }));
  const env = { ...GIT_ENV, FLIGHTDECK_HOME: home, FLIGHTDECK_DESKTOP_SESSIONS: path.join(base, 'desktop'), PATH: `${bin}:${path.dirname(GIT)}:/usr/bin:/bin` };
  const reindex = await main(['reindex'], { env, cwd: base, stdout: { write() {} }, stderr: { write() {} } });
  assert.equal(reindex, 0);
  const built = { base, repo, origin, bin, home, env, where };
  // The agent in `sess` is waiting, and the one in `merged` said goodbye.
  for (const event of ['UserPromptSubmit', 'Stop']) await hook(event, '0c0c0c0c-0000-4000-8000-000000000001', where.sess, 'T-01 Open', env);
  for (const event of ['UserPromptSubmit', 'Stop', 'SessionEnd']) await hook(event, '0c0c0c0c-0000-4000-8000-000000000002', where.merged, 'T-01 Done', env);
  return built;
}

// What a sweep of acme-sweep would do (or does, with `run`), as `fdeck close --sweep` would ask for it.
async function sweep({ run, expect, cwd, config, fixture } = {}) {
  const fx = fixture ?? (await sweepFixture());
  const index = await readIndex({ env: fx.env, cwd: cwd ?? fx.base, values: {}, warn() {}, closeAfter() {} });
  try {
    const identity = repoRows(index.db).find((row) => row.name === 'acme-sweep').identity;
    const context = { db: index.db, config: config ? config(index.config) : index.config, signals: index, env: fx.env, cwd: cwd ?? fx.base, log: () => {} };
    const target = { label: 'acme-sweep', identity, sweep: true };
    return run ? await closeTarget(target, context, expect === undefined ? {} : { expect }) : await planClose(target, context);
  } finally {
    index.db.close();
  }
}

const name = (fx, entry) => (entry.kind === 'build' ? `${path.basename(entry.worktree === fx.repo ? 'main' : entry.worktree)}/${path.basename(entry.path)}`
  : entry.name ?? (entry.path === fx.repo ? 'main' : path.basename(entry.path)));
const stays = (fx, p, kind) => Object.fromEntries(p.kept.filter((k) => k.kind === kind).map((k) => [name(fx, k), k.reason]));
const leaves = (fx, p, kind) => p.items.filter((i) => i.kind === kind).map((i) => name(fx, i)).sort();

test('a sweep lists what goes and keeps the rest with its reason, and touches nothing', async () => {
  const fx = await sweepFixture();
  const trees = fs.readdirSync(path.join(fx.repo, '.claude', 'worktrees')).sort();
  const refs = git(fx.repo, 'for-each-ref', '--format=%(refname) %(objectname)');
  const p = await sweep();

  assert.deepEqual(leaves(fx, p, 'worktree'), ['merged']);
  assert.deepEqual(stays(fx, p, 'worktree'), {
    sess: 'session-open', dirty: 'dirty', open: 'unmerged', closed: 'closed-pr', stale: 'unmerged', fresh: 'no-own-commits', detached: 'detached',
  });
  // A branch with a worktree that stays is checked out there; the others show their own reason. A row that is closed is
  // no base, a release line that is not merged and an open pull request are.
  assert.deepEqual(leaves(fx, p, 'branch'), ['feat/merged', 'release/acme-old']);
  assert.deepEqual(stays(fx, p, 'branch'), {
    main: 'default-branch', 'feat/open': 'checked-out', 'feat/closed': 'checked-out', 'feat/stale': 'checked-out', 'feat/fresh': 'checked-out',
    'feat/dirty': 'checked-out', 'feat/sess': 'checked-out', 'release/acme-p1': 'base-branch', 'release/acme-p2': 'base-branch',
    'feat/stack-base': 'base-branch', 'feat/lone-closed': 'closed-pr', 'feat/lone-old': 'unmerged', 'feat/lone-fresh': 'no-own-commits',
  });
  // A merged pull request that holds the tip of a base branch is no reason to delete it on origin.
  assert.deepEqual(leaves(fx, p, 'remote'), ['origin/feat/merged']);
  assert.equal(stays(fx, p, 'remote')['origin/release/acme-p1'], 'base-branch');
  assert.equal(stays(fx, p, 'remote')['origin/main'], 'default-branch');
  // Build output goes from the main checkout and from worktrees that stay: not where a session is open (a worktree under
  // the main checkout counts for it too), and not what git does not ignore.
  assert.deepEqual(leaves(fx, p, 'build'), ['closed', 'detached', 'dirty', 'fresh', 'merged', 'open', 'stale'].map((n) => `${n}/node_modules`));
  assert.deepEqual(stays(fx, p, 'build'), {
    'main/node_modules': 'session-open', 'main/dist': 'session-open', 'main/build': 'not-ignored', 'sess/node_modules': 'session-open',
  });
  assert.equal(p.kept.find((k) => k.reason === 'closed-pr').why, 'its pull request was closed without merging: a sweep leaves it');

  // Run from inside a worktree, its build stays too.
  const inside = await sweep({ cwd: fx.where.open });
  assert.equal(stays(fx, inside, 'build')['open/node_modules'], 'here');

  assert.deepEqual([fs.readdirSync(path.join(fx.repo, '.claude', 'worktrees')).sort(), git(fx.repo, 'for-each-ref', '--format=%(refname) %(objectname)')], [trees, refs]);
  assert.ok(fs.existsSync(path.join(fx.repo, 'node_modules', 'pkg', 'index.js')));
});

test('a sweep keeps the build output where a session is open that the board hides, hidden by a close or archived', async () => {
  const fx = await sweepFixture();
  // The agent in `sess` ends, so only the hidden sessions below can hold the main checkout.
  await hook('SessionEnd', '0c0c0c0c-0000-4000-8000-000000000001', fx.where.sess, 'T-01 Open', fx.env);
  const id = '0c0c0c0c-0000-4000-8000-000000000003';
  for (const event of ['UserPromptSubmit', 'Stop']) await hook(event, id, fx.repo, 'T-01 Open', fx.env);
  const db = await openIndex(fx.home);
  closeSession(db, { tool: 'claude', sessionId: id }, 'T-01', Date.now() + 1000);
  db.close();
  const p = await sweep();
  assert.deepEqual(stays(fx, p, 'build')['main/node_modules'], 'session-open');
  assert.deepEqual(leaves(fx, p, 'build').filter((n) => n.startsWith('main/')), []);
  // The fixture is shared: put the sessions back as they were.
  await hook('SessionEnd', id, fx.repo, 'T-01 Open', fx.env);
  for (const event of ['UserPromptSubmit', 'Stop']) await hook(event, '0c0c0c0c-0000-4000-8000-000000000001', fx.where.sess, 'T-01 Open', fx.env);
});

test('a sweep keeps a build folder that holds another worktree, and a run leaves that worktree and its work', async () => {
  const fx = await buildSweep();
  await hook('SessionEnd', '0c0c0c0c-0000-4000-8000-000000000001', fx.where.sess, 'T-01 Open', fx.env);
  // `dist/` is ignored, so it is build output: but a worktree was made inside it, with work that is not committed.
  const inner = path.join(fx.repo, 'dist', 'wt');
  git(fx.repo, 'worktree', 'add', '-q', '-b', 'feat/inner', inner);
  write(path.join(inner, 'draft.txt'), 'not committed\n');

  const dry = await sweep({ fixture: fx });
  assert.deepEqual(leaves(fx, dry, 'build').filter((n) => n.startsWith('main/')), ['main/node_modules']);
  assert.equal(stays(fx, dry, 'build')['main/dist'], 'nested');

  const done = await sweep({ fixture: fx, run: true, expect: dry.fingerprint });
  assert.equal(done.result.ok, true);
  assert.equal(fs.readFileSync(path.join(inner, 'draft.txt'), 'utf8'), 'not committed\n');
  assert.equal(git(fx.repo, 'rev-parse', '--verify', 'feat/inner').length > 0, true);
});

test('a sweep with gh unanswered removes no branch that is not in the default branch, and no remote one', async () => {
  const fx = await sweepFixture();
  fs.writeFileSync(path.join(fx.bin, 'broken'), '');
  const db = await openIndex(fx.home);
  db.exec("DELETE FROM cache WHERE key LIKE 'gh:%'");
  db.close();
  try {
    const p = await sweep();
    // What is in main by git alone goes (the open pull request on `feat/stack-base` is not known); whatever hangs on a pull request waits.
    assert.deepEqual(leaves(fx, p, 'branch'), ['feat/merged', 'feat/stack-base', 'release/acme-old']);
    assert.deepEqual(leaves(fx, p, 'remote'), []);
    assert.equal(stays(fx, p, 'remote')['origin/feat/merged'], 'pr-unknown');
    assert.deepEqual([stays(fx, p, 'branch')['feat/lone-closed'], stays(fx, p, 'branch')['feat/lone-old'], stays(fx, p, 'worktree').closed],
      ['pr-unknown', 'pr-unknown', 'pr-unknown']);
  } finally {
    // The failure is cached for a while: forget it, so the next test asks gh again.
    fs.rmSync(path.join(fx.bin, 'broken'));
    const again = await openIndex(fx.home);
    again.exec("DELETE FROM cache WHERE key LIKE 'gh:%'");
    again.close();
  }
});

test('a sweep outside the roots, or with none, lists nothing as a candidate', async () => {
  const fx = await sweepFixture();
  const elsewhere = path.join(fx.base, 'elsewhere');
  fs.mkdirSync(elsewhere);
  for (const [roots, reason] of [[[elsewhere], 'outside-roots'], [[], 'no-roots']]) {
    const p = await sweep({ config: (config) => ({ ...config, roots }) });
    assert.deepEqual([p.items, p.kept.map((k) => k.reason)], [[], [reason]]);
  }
});

test('a sweep does what its dry run listed and nothing else, stops at the first step that fails, and forgets what it measured', {
  skip: process.getuid?.() === 0 && 'root ignores the folder mode that makes a step fail',
}, async () => {
  const fx = await sweepFixture();
  // The agent in `sess` ends: nothing holds the main checkout or that worktree any more.
  await hook('SessionEnd', '0c0c0c0c-0000-4000-8000-000000000001', fx.where.sess, 'T-01 Open', fx.env);
  const dry = await sweep();
  assert.equal((await sweep()).fingerprint, dry.fingerprint, 'the same repo plans the same twice');
  assert.deepEqual(leaves(fx, dry, 'build').filter((n) => n.startsWith('main/')), ['main/dist', 'main/node_modules']);
  assert.deepEqual(leaves(fx, dry, 'worktree'), ['merged', 'sess']);
  const status = git(fx.repo, 'status', '--porcelain');
  const listed = (p) => p.items.map((i) => [i.kind, i.path ?? i.name ?? i.sessionId].join(' '));

  // A fingerprint that is not the plan's removes nothing.
  assert.equal((await sweep({ run: true, expect: 'not-the-fingerprint' })).changed, true);
  assert.ok(fs.existsSync(fx.where.merged) && fs.existsSync(path.join(fx.repo, 'dist', 'app.js')));

  const db = await openIndex(fx.home);
  for (const dir of [fx.repo, fx.where.open]) put(db, `disk:${dir}`, { value: { bytes: 1 } });
  // A build folder that cannot be emptied fails its step; nothing after it runs.
  fs.chmodSync(path.join(fx.repo, 'dist'), 0o555);
  const failed = await sweep({ run: true, expect: dry.fingerprint });
  fs.chmodSync(path.join(fx.repo, 'dist'), 0o755);
  const at = failed.result.items.findIndex((i) => i.status === 'failed');
  assert.ok(at >= 0, 'a step failed');
  assert.ok(failed.result.items.slice(at + 1).every((i) => i.status === 'not run'));
  assert.ok(fs.existsSync(fx.where.merged) && git(fx.repo, 'rev-parse', '--verify', 'feat/merged'));

  const again = await sweep();
  const done = await sweep({ run: true, expect: again.fingerprint });
  assert.equal(done.result.ok, true);
  assert.deepEqual(done.result.items.map((i) => [i.kind, i.path ?? i.name ?? i.sessionId].join(' ')).sort(), listed(again).sort());
  assert.ok(done.result.freed > 0);
  // Gone: the build of the main checkout and of a worktree that stays, the worktrees and branches that were merged.
  const gone = [path.join(fx.repo, 'node_modules'), path.join(fx.repo, 'dist'), path.join(fx.where.open, 'node_modules'), fx.where.merged, fx.where.sess];
  assert.deepEqual(gone.filter((p) => fs.existsSync(p)), []);
  assert.deepEqual(['disk:' + fx.repo, 'disk:' + fx.where.open].map((key) => peek(db, key)), [null, null]);
  db.close();
  // Left alone: what git does not ignore, a user's file, the work of a worktree that stays, the branches that are not merged.
  assert.deepEqual([fs.existsSync(path.join(fx.repo, 'build', 'old.txt')), fs.readFileSync(path.join(fx.repo, 'notes.txt'), 'utf8'),
    fs.readFileSync(path.join(fx.where.dirty, 'changed.txt'), 'utf8'), git(fx.repo, 'status', '--porcelain')], [true, 'mine\n', 'changed\n', status]);
  assert.deepEqual(git(fx.repo, 'for-each-ref', '--format=%(refname:short)', 'refs/heads').split('\n').filter((b) => /merged|sess|release\/acme-old/.test(b)), []);
  assert.equal(git(fx.repo, 'ls-remote', 'origin', 'refs/heads/feat/merged'), '');
  assert.ok(git(fx.repo, 'ls-remote', 'origin', 'refs/heads/feat/open').includes('refs/heads/feat/open'));
});

// ---- sweep through the CLI and the API ---------------------------------------------------------------------------------
async function sweepCli(fx, ...argv) {
  const out = { out: '', err: '' };
  out.code = await main(['close', ...argv], { env: fx.env, cwd: fx.base, stdout: { write: (s) => (out.out += s) }, stderr: { write: (s) => (out.err += s) } });
  return out;
}
const jsonLines = (text) => text.trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
// What a sweep may remove, as a person would look at it: worktrees, refs here and on origin, and the build folders.
const standing = (fx) => JSON.stringify([
  fs.readdirSync(path.join(fx.repo, '.claude', 'worktrees')).sort(), git(fx.repo, 'for-each-ref', '--format=%(refname) %(objectname)'),
  git(fx.origin, 'for-each-ref', '--format=%(refname) %(objectname)'),
  [fx.repo, fx.where.open, fx.where.merged].map((dir) => fs.existsSync(path.join(dir, 'node_modules'))),
]);

test('sweep by CLI: a dry run lists and ends with the fingerprint, and only a run with that fingerprint removes what was listed', async () => {
  const fx = await buildSweep();
  // The agent in `sess` ends, so nothing holds the main checkout's build any more.
  await hook('SessionEnd', '0c0c0c0c-0000-4000-8000-000000000001', fx.where.sess, 'T-01 Open', fx.env);
  const before = standing(fx);
  const dry = await sweepCli(fx, '--sweep', 'acme-sweep');
  assert.equal(dry.code, 0);
  const lines = dry.out.trim().split('\n');
  assert.match(lines[0], /^close acme-sweep \(dry run\): \d+ to remove, \d+ kept, /);
  const fingerprint = lines.at(-1).match(/^fingerprint (\S+)$/)?.[1];
  assert.ok(fingerprint, 'the last line is the fingerprint');
  assert.equal(standing(fx), before, 'a dry run removes nothing');
  assert.equal((await sweepCli(fx, '--sweep', 'acme-sweep', '--dry-run')).code, 0);
  assert.equal(standing(fx), before, '--dry-run is accepted and removes nothing');

  const json = jsonLines((await sweepCli(fx, '--sweep', 'acme-sweep', '--json')).out);
  const summary = json.find((l) => l.type === 'close');
  assert.deepEqual([summary.task, summary.repo, summary.dryRun, summary.fingerprint], [null, 'acme-sweep', true, fingerprint]);
  assert.ok(json.filter((l) => l.type === 'item').every((l) => l.task === null));

  const run = await sweepCli(fx, '--sweep', 'acme-sweep', '--yes', '--fingerprint', fingerprint);
  assert.equal(run.code, 0, run.err);
  assert.match(run.out, /^closed acme-sweep: \d+ removed, .+ freed$/m);
  assert.ok(!fs.existsSync(fx.where.merged) && !fs.existsSync(path.join(fx.repo, 'dist')) && !fs.existsSync(path.join(fx.where.open, 'node_modules')));
  assert.ok(fs.existsSync(fx.where.open) && fs.existsSync(fx.where.dirty), 'a worktree with work in it stays');

  // Repeated, it lists only what stays: nothing to remove, and the exit says so.
  const again = await sweepCli(fx, '--sweep', 'acme-sweep', '--json');
  const left = jsonLines(again.out);
  assert.deepEqual([again.code, left.find((l) => l.type === 'close').removing, left.filter((l) => l.action === 'remove')], [3, 0, []]);
});

test('sweep by CLI: usage errors exit 2 and touch nothing; a repo that is not there exits 3', async () => {
  const fx = await buildSweep();
  const before = standing(fx);
  for (const argv of [
    ['--sweep', 'acme-sweep', '--yes'], ['--sweep', 'acme-sweep', '--yes', '--fingerprint', ''], ['--sweep', 'acme-sweep', '--fingerprint', 'abc'],
    ['--sweep'], ['--sweep', 'T-01'], ['--sweep', 'feat/merged'], ['--sweep', 'acme-sweep', 'T-01'], ['--sweep', 'acme-sweep', '--merged'],
    ['--sweep', 'acme-sweep', '--repo', 'acme-sweep'],
  ]) assert.equal((await sweepCli(fx, ...argv)).code, 2, argv.join(' '));
  assert.equal(standing(fx), before);

  const unknown = await sweepCli(fx, '--sweep', 'acme-nowhere');
  // The line about the repo, once. The index may warn on stderr too (localci missing on a machine without it): that is the host's.
  assert.deepEqual([unknown.code, unknown.out, unknown.err.split('\n').filter((line) => line.includes('acme-nowhere'))],
    [3, '', ['fdeck: no repo "acme-nowhere" in the index']]);
  // A task or a branch given the old way is unchanged by all this.
  assert.equal((await sweepCli(fx, 'feat/merged', '--repo', 'acme-sweep', '--dry-run')).code, 0);
  assert.equal(standing(fx), before);
});

test('sweep by CLI: a fingerprint that no longer holds removes nothing and exits 1', async () => {
  const fx = await buildSweep();
  const fingerprint = (await sweepCli(fx, '--sweep', 'acme-sweep')).out.trim().split('\n').at(-1).split(' ')[1];
  // Something moved since the list was shown: a new build folder in a worktree that stays.
  write(path.join(fx.where.open, 'dist', 'late.js'), 'late\n');
  const before = standing(fx);
  const run = await sweepCli(fx, '--sweep', 'acme-sweep', '--yes', '--fingerprint', fingerprint);
  assert.equal(run.code, 1);
  assert.match(run.err, /not the one you were shown/);
  assert.equal(standing(fx), before);
  assert.ok(fs.existsSync(path.join(fx.where.open, 'dist', 'late.js')));
});

test('sweep by CLI: a name two repos share exits 2 with both listed, and removes nothing', async () => {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fdeck-twins-')));
  temps.push(base);
  const folders = ['north', 'south'].map((where) => path.join(base, 'projects', where, 'acme-dup'));
  folders.forEach((dir, i) => {
    fs.mkdirSync(dir, { recursive: true });
    git(dir, 'init', '-q', '-b', 'main');
    git(dir, 'remote', 'add', 'origin', `https://github.com/acme/dup-${i}.git`);
    write(path.join(dir, 'a.txt'), 'a\n');
    write(path.join(dir, '.gitignore'), 'node_modules/\n');
    git(dir, 'add', '.');
    git(dir, 'commit', '-q', '-m', 'start');
    write(path.join(dir, 'node_modules', 'x.js'), 'x\n');
  });
  const home = path.join(base, 'home');
  write(path.join(home, 'config.json'), JSON.stringify({ roots: [path.join(base, 'projects')] }));
  const env = { ...GIT_ENV, FLIGHTDECK_HOME: home, FLIGHTDECK_DESKTOP_SESSIONS: path.join(base, 'desktop'), PATH: `${path.dirname(GIT)}:/usr/bin:/bin` };
  assert.equal(await main(['reindex'], { env, cwd: base, stdout: { write() {} }, stderr: { write() {} } }), 0);
  const fx = { env, base };
  const answer = await sweepCli(fx, '--sweep', 'acme-dup');
  assert.equal(answer.code, 2);
  assert.ok(folders.every((dir) => answer.out.includes(dir)), 'both are listed');
  assert.ok(folders.every((dir) => fs.existsSync(path.join(dir, 'node_modules'))));
});

test('sweep by CLI: with gh unanswered, the branches that hang on a pull request are listed as pr-unknown and a run leaves them', async () => {
  const fx = await buildSweep();
  fs.writeFileSync(path.join(fx.bin, 'broken'), '');
  const unknown = ['feat/lone-closed', 'feat/lone-old'];
  const dry = jsonLines((await sweepCli(fx, '--sweep', 'acme-sweep', '--json')).out);
  const kept = dry.filter((l) => l.action === 'keep');
  assert.deepEqual(unknown.map((name) => kept.find((l) => l.kind === 'branch' && l.name === name)?.reason), ['pr-unknown', 'pr-unknown']);
  assert.equal(kept.find((l) => l.kind === 'remote' && l.name === 'origin/feat/merged')?.reason, 'pr-unknown');
  const fingerprint = dry.find((l) => l.type === 'close').fingerprint;

  const run = await sweepCli(fx, '--sweep', 'acme-sweep', '--yes', '--fingerprint', fingerprint);
  assert.equal(run.code, 0, run.err);
  // What is in main by git alone went; no branch that waits on a pull request did, and nothing on origin.
  for (const name of [...unknown, 'feat/closed', 'feat/stale']) assert.ok(hasRef(fx.repo, `refs/heads/${name}`), name);
  assert.ok(git(fx.repo, 'ls-remote', 'origin', 'refs/heads/feat/merged').includes('refs/heads/feat/merged'));
});

test('sweep by API: a dry run returns the plan, a run needs its fingerprint, and runs only that plan', async () => {
  const fx = await buildSweep();
  const daemon = createDaemon({ env: fx.env, notify: async () => {} });
  assert.equal((await daemon.open()).ok, true);
  try {
    const server = await daemon.serve();
    const send = (body) => request(server.port, server.token, body);
    const dry = await send({ repo: 'acme-sweep', dryRun: true });
    assert.deepEqual([dry.status, dry.body.dryRun, dry.body.plan.label], [200, true, 'acme-sweep']);
    assert.ok(dry.body.plan.items.length > 0);
    const before = standing(fx);

    for (const body of [{ repo: 'acme-sweep', dryRun: false }, { repo: 'acme-sweep', id: 'T-01', dryRun: true }, { dryRun: true }]) {
      assert.equal((await send(body)).status, 400, JSON.stringify(body));
    }
    assert.equal((await send({ repo: 'acme-nowhere', dryRun: true })).status, 404);
    assert.equal(standing(fx), before, 'nothing above removed anything');

    // The plan moved after the dry run: nothing runs, and the new plan comes back.
    write(path.join(fx.where.open, 'dist', 'late.js'), 'late\n');
    const stale = await send({ repo: 'acme-sweep', dryRun: false, plan: dry.body.plan.fingerprint });
    assert.deepEqual([stale.status, stale.body.changed], [200, true]);
    assert.equal(standing(fx), before);

    const seen = await send({ repo: 'acme-sweep', dryRun: true });
    const done = await send({ repo: 'acme-sweep', dryRun: false, plan: seen.body.plan.fingerprint });
    assert.deepEqual([done.status, done.body.changed, done.body.result.ok], [200, false, true]);
    assert.ok(!fs.existsSync(fx.where.merged) && !fs.existsSync(path.join(fx.where.open, 'dist')));
  } finally {
    await daemon.stop();
  }
});

test('a sweep takes the build output of a versioned package, and nothing inside an ignored folder that is not build output', async () => {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fdeck-venv-')));
  temps.push(base);
  const origin = path.join(base, 'origin.git');
  const repo = path.join(base, 'projects', 'acme-py');
  git(base, 'init', '-q', '--bare', '-b', 'main', origin);
  fs.mkdirSync(repo, { recursive: true });
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'remote', 'add', 'origin', origin);
  write(path.join(repo, '.gitignore'), '.venv/\nbuild/\n');
  write(path.join(repo, 'packages', 'api', 'setup.py'), 'setup\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'start');
  git(repo, 'push', '-q', 'origin', 'main');
  // pip has a module of its own named `build`. `python -m venv` writes a `*` .gitignore inside the environment, so git
  // ignores what is in `tools/env` without ignoring the folder itself.
  const pip = path.join('lib', 'python3.14', 'site-packages', 'pip', '_internal', 'operations', 'build', 'wheel.py');
  const code = [path.join(repo, '.venv', pip), path.join(repo, 'tools', 'env', pip)];
  code.forEach((file) => write(file, 'code\n'));
  write(path.join(repo, 'tools', 'env', '.gitignore'), '*\n');
  write(path.join(repo, 'packages', 'api', 'build', 'api.whl'), 'built\n');
  // A package no longer versioned here that left only its build behind.
  write(path.join(repo, 'packages', 'gone', 'build', 'gone.whl'), 'built\n');

  const env = { ...GIT_ENV, FLIGHTDECK_HOME: path.join(base, 'home'), FLIGHTDECK_DESKTOP_SESSIONS: path.join(base, 'desktop'), PATH: `${path.dirname(GIT)}:/usr/bin:/bin` };
  write(path.join(base, 'home', 'config.json'), JSON.stringify({ roots: [path.join(base, 'projects')] }));
  assert.equal(await main(['reindex'], { env, cwd: base, stdout: { write() {} }, stderr: { write() {} } }), 0);
  const fx = { env, base };
  const built = ['api', 'gone'].map((name) => path.join(repo, 'packages', name, 'build'));

  const dry = jsonLines((await sweepCli(fx, '--sweep', 'acme-py', '--json')).out);
  assert.deepEqual(dry.filter((l) => l.kind === 'build').map((l) => [l.action, l.path]).sort(), built.map((dir) => ['remove', dir]));
  const daemon = createDaemon({ env, notify: async () => {} });
  assert.equal((await daemon.open()).ok, true);
  try {
    const server = await daemon.serve();
    const { body } = await request(server.port, server.token, { repo: 'acme-py', dryRun: true });
    assert.deepEqual(body.plan.items.filter((i) => i.kind === 'build').map((i) => i.path).sort(), built);
  } finally {
    await daemon.stop();
  }

  const run = await sweepCli(fx, '--sweep', 'acme-py', '--yes', '--fingerprint', dry.find((l) => l.type === 'close').fingerprint);
  assert.equal(run.code, 0, run.err);
  assert.deepEqual(built.map((dir) => fs.existsSync(dir)), [false, false]);
  assert.deepEqual(code.map((file) => fs.existsSync(file)), [true, true]);
});
