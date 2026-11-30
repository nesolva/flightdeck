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
import { openIndex } from '../src/index/db.mjs';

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

async function hook(event, id, cwd, title) {
  await runHook(['claude', event], { env: ws.env, stdin: Readable.from([JSON.stringify({
    session_id: id, cwd, hook_event_name: event, prompt_id: 'p-1', session_title: title, transcript_path: path.join(ws.base, 't.jsonl'),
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
  for (const argv of [['T-47'], ['--merged', '--yes']]) {
    for (const blank of ['', '  ']) assert.equal((await sc.run('close', ...argv, '--fingerprint', blank)).code, 2);
  }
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
