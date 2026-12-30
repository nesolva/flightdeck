import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, test } from 'node:test';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { cached, peek, put } from '../src/collect/cache.mjs';
import { attachPulls } from '../src/collect/gh.mjs';
import { forgottenBranches, measureWorktree, readRepos } from '../src/collect/git.mjs';
import { failingSuites, matchRuns } from '../src/collect/localci.mjs';
import { collectSignals, repoRows } from '../src/collect/signals.mjs';
import { main } from '../src/cli/_main.mjs';
import { needsList, questionList } from '../src/cli/_needs.mjs';
import { localTime } from '../src/cli/_time.mjs';
import { dueNotifications } from '../src/daemon/notify.mjs';
import { loadConfig } from '../src/index/config.mjs';
import { conflictOf, landedByPull } from '../src/index/conflict.mjs';
import { openIndex } from '../src/index/db.mjs';
import { loadRoadmaps, settle } from '../src/index/query.mjs';
import { reindex } from '../src/index/reindex.mjs';

const BIN = fileURLToPath(new URL('../bin/deck.mjs', import.meta.url));
const DAY = 24 * 60 * 60 * 1000;
const temps = [];
after(() => temps.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true })));

function tempDir() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fdeck-')));
  temps.push(dir);
  return dir;
}

const write = (file, text) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};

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

// A real repository, `daysAgo` backdating the commits and the reflog.
function repository(dir, { origin } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  const git = (daysAgo, ...args) => {
    const date = new Date(Date.now() - daysAgo * DAY).toISOString();
    return execFileSync(GIT, ['-C', dir, ...args], {
      env: { ...GIT_ENV, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
      stdio: ['ignore', 'pipe', 'pipe'],
    }).toString().trim();
  };
  git(0, 'init', '-q', '-b', 'main');
  if (origin) git(0, 'remote', 'add', 'origin', origin);
  let n = 0;
  const commit = (daysAgo) => {
    write(path.join(dir, `file-${++n}.txt`), `${n}\n`);
    git(daysAgo, 'add', `file-${n}.txt`);
    git(daysAgo, 'commit', '-q', '-m', `change ${n}`);
    return git(daysAgo, 'rev-parse', 'HEAD');
  };
  // A branch with one commit of its own, back on main afterwards.
  const branch = (name, daysAgo) => {
    git(daysAgo, 'checkout', '-q', '-b', name);
    const sha = commit(daysAgo);
    git(daysAgo, 'checkout', '-q', 'main');
    return sha;
  };
  return { dir, git, commit, branch };
}

// `gh` and `localci` as scripts that print a file. Each gh call adds a line to `gh.calls`.
function stubTools({ pulls = [], runs = [], show = [], ghDelay = 0, ghExit = 0 } = {}) {
  const dir = tempDir();
  const lines = (list) => list.map((item) => `${JSON.stringify(item)}\n`).join('');
  write(path.join(dir, 'pulls.json'), JSON.stringify(pulls));
  write(path.join(dir, 'runs.jsonl'), lines(runs));
  write(path.join(dir, 'show.jsonl'), lines(show));
  write(path.join(dir, 'gh'), `#!/bin/sh\necho "$@" >> '${dir}/gh.calls'\n/bin/sleep ${ghDelay}\n/bin/cat '${dir}/pulls.json'\nexit ${ghExit}\n`);
  write(path.join(dir, 'localci'), `#!/bin/sh\nif [ "$1" = show ]; then /bin/cat '${dir}/show.jsonl'; else /bin/cat '${dir}/runs.jsonl'; fi\n`);
  for (const tool of ['gh', 'localci']) fs.chmodSync(path.join(dir, tool), 0o755);
  const calls = () => (fs.existsSync(path.join(dir, 'gh.calls')) ? fs.readFileSync(path.join(dir, 'gh.calls'), 'utf8').trim().split('\n').length : 0);
  return { PATH: `${dir}:${path.dirname(GIT)}:/usr/bin:/bin`, calls };
}

// A PATH with git and nothing else: on some machines gh shares a folder with it.
function onlyGit() {
  const dir = tempDir();
  fs.symlinkSync(GIT, path.join(dir, 'git'));
  return dir;
}

const pull = (number, headRefName, more = {}) => ({
  number, headRefName, baseRefName: 'main', title: `PR ${number}`, body: '', state: 'OPEN', isDraft: false,
  mergedAt: null, updatedAt: new Date().toISOString(), url: `https://github.com/acme/acme-api/pull/${number}`,
  reviewDecision: '', statusCheckRollup: [], ...more,
});

const check = (name, conclusion, startedAt) => ({ __typename: 'CheckRun', name, workflowName: 'ci', status: 'COMPLETED', conclusion, startedAt });

const roadmapText = (rows, { questions = ['Which gateway?'], release = '' } = {}) => `# Checkout: roadmap

## Goal
Pay in one step.

## Phases and tasks
${release}
| Task | Repo | Status | PR |
|---|---|---|---|
${rows.join('\n')}

## Open questions
${questions.map((q) => `- ${q}`).join('\n')}
`;

const ROWS = [
  '| T-01 Stuck one | acme-api | blocked | |',
  '| [T-02](tasks/T-02.md) Pay endpoint | acme-api | in progress | |',
  '| T-03 Receipts | acme-api | in progress | [#3](https://github.com/acme/acme-api/pull/3) |',
];

// One repo with a roadmap and the branch of its T-02, indexed.
async function workspace(rows = ROWS, options) {
  const root = tempDir();
  const home = tempDir();
  const repo = repository(path.join(root, 'acme-api'), { origin: 'https://github.com/acme/acme-api.git' });
  const base = repo.commit(10);
  const tip = repo.branch('feat/pay', 1);
  const plan = path.join(repo.dir, 'docs', 'plan');
  write(path.join(plan, 'ROADMAP.md'), roadmapText(rows, options));
  write(path.join(plan, 'tasks', 'T-02.md'), '# T-02\n\n- **Branch:** feat/pay · **Base branch:** main\n\n## Goal\nPay.\n');
  const config = loadConfig(home);
  const db = await openIndex(home);
  reindex(db, config, [root], { prune: true });
  return { root, home, repo, base, tip, plan, db, config };
}

async function fdeck(ws, env, ...argv) {
  let out = '';
  let err = '';
  const code = await main(argv, {
    env: { FLIGHTDECK_HOME: ws.home, ...env },
    cwd: ws.root,
    stdout: { write: (text) => (out += text) },
    stderr: { write: (text) => (err += text) },
  });
  return { code, lines: out.split('\n').filter(Boolean), errors: err.split('\n').filter(Boolean) };
}

test('needs-you items come in the order of the four rules', async () => {
  const release = '<!-- Release PR: release/checkout-p1 → main -->';
  const ws = await workspace(ROWS, { release });
  const tools = stubTools({
    pulls: [
      // The latest run of each check is the one that counts: lint broke since, e2e was fixed since.
      pull(2, 'feat/pay', {
        statusCheckRollup: [
          check('lint', 'SUCCESS', '2026-01-01T00:00:00Z'), check('lint', 'FAILURE', '2026-01-02T00:00:00Z'),
          check('e2e', 'FAILURE', '2026-01-01T00:00:00Z'), check('e2e', 'SUCCESS', '2026-01-02T00:00:00Z'),
        ],
      }),
      pull(3, 'feat/receipts'),
      pull(9, 'release/checkout-p1', { statusCheckRollup: [{ __typename: 'StatusContext', context: 'deploy', state: 'ERROR' }] }),
    ],
  });
  const now = Date.now();
  const { roadmaps } = await collectSignals(ws.db, ws.config, loadRoadmaps(ws.db, ws.config, { now }), {
    env: tools, home: ws.home, now,
  });
  const [roadmap] = roadmaps;
  const session = (state, reason, tid) => ({
    tool: 'claude', state, reason, lastEvent: new Date().toISOString(), title: tid ?? 'loose',
    roadmap: tid ? roadmap : null, task: tid ? roadmap.tasks.find((t) => t.tid === tid) : null,
  });
  const list = (sessions) => {
    roadmap.sessions = sessions.filter((s) => s.roadmap);
    settle(roadmaps, ws.config, now);
    return needsList(roadmaps, sessions).map((item) => `${item.status ?? item.kind} ${item.id ?? item.pr ?? '-'}`);
  };

  // T-02's sessions finished too, but its pull request fails a check: it is failing, and not ready as well.
  const finished = [session('waiting', 'done', 'T-03'), session('waiting', 'done', 'T-02')];
  assert.deepEqual(
    list([...finished, session('waiting', 'asked', 'T-01'), session('permission', null)]),
    ['permission -', 'asked T-01', 'blocked T-01', 'ready T-03', 'failing T-02', 'failing 9'],
  );
  // A suite localci saw fail counts as a failing check too.
  const [receipts] = roadmap.tasks.find((t) => t.tid === 'T-03').pulls;
  receipts.localFailing = ['unit'];
  assert.deepEqual(list(finished), ['blocked T-01', 'failing T-02', 'failing T-03', 'failing 9']);
  delete receipts.localFailing;
  assert.deepEqual(needsList(roadmaps, []).find((item) => item.id === 'T-02').checks, ['lint']);
  // A task is not ready while one of its sessions still works, nor when it has no session at all.
  assert.ok(!list([session('ended', null, 'T-03'), session('working', null, 'T-03')]).includes('ready T-03'));
  assert.ok(!list([]).some((line) => line.startsWith('ready')));
});

test('open questions are listed apart and change no state, and a finished roadmap has none', async () => {
  const root = tempDir();
  const home = tempDir();
  const plan = (repo, rows) => {
    const file = path.join(root, repo, 'plan', 'ROADMAP.md');
    write(file, roadmapText(rows));
    return file;
  };
  plan('acme-cli', ['| T-01 a | | merged | |', '| T-02 b | | dropped | |']);
  plan('acme-web', ['| T-01 a | | merged | |', '| T-02 b | | todo | |']);
  plan('acme-api', ['| T-01 a | | in progress | |']);
  const old = new Date(Date.now() - 30 * DAY);
  fs.utimesSync(plan('acme-docs', ['| T-01 a | | todo | |']), old, old);
  write(path.join(root, 'globex-shop/plan/ROADMAP.md'),
    '# Shop\n\n## Phases and tasks\n| Task | State |\n|---|---|\n| T-01 a | todo |\n\n## Open questions\n- Which region?\n');
  // Fixtures of a repo under the roots are not roadmaps of yours.
  write(path.join(root, 'acme-web/test/fixtures/plan/ROADMAP.md'), roadmapText(['| T-01 a | | todo | |']));
  const config = loadConfig(home);
  const db = await openIndex(home);
  reindex(db, config, [root], { prune: true });
  const roadmaps = loadRoadmaps(db, config);
  assert.deepEqual(Object.fromEntries(roadmaps.map((r) => [r.ref, r.state])), {
    'acme-cli/plan': 'done', 'acme-web/plan': 'idle', 'acme-api/plan': 'in flight', 'acme-docs/plan': 'idle',
    'globex-shop/plan': 'unparsed',
  });
  assert.deepEqual(needsList(roadmaps, []), []);
  const listed = () => questionList(roadmaps).map((q) => q.ref).sort();
  assert.deepEqual(listed(), ['acme-api/plan', 'acme-docs/plan', 'acme-web/plan']);
  assert.deepEqual(questionList(roadmaps).find((q) => q.ref === 'acme-web/plan'),
    { ref: 'acme-web/plan', count: 1, title: 'Which gateway?' });
  roadmaps.find((r) => r.ref === 'acme-web/plan').snoozed = { all: true, tasks: new Set() };
  assert.deepEqual(listed(), ['acme-api/plan', 'acme-docs/plan']);
});

test('a row blocked by another row of its roadmap waits on nobody; any other blocked row waits on you', async (t) => {
  const root = tempDir();
  const home = tempDir();
  const plan = path.join(root, 'acme-api', 'docs', 'plan');
  const rows = [
    ['T-01', '', 'todo'],
    ['T-02', 'T-01', 'blocked'],
    ['T-03', '[T-01](tasks/T-01.md), T-05 (the schema, second version) integrated', 'blocked'],
    ['T-04', 'T-01 merged', 'blocked'],
    ['T-05', '', 'integrated'],
    ['[T-06](tasks/T-06.md)', 'T-01', 'blocked'],
    ['[T-07](tasks/T-07.md)', 'T-01', 'blocked'],
    ['T-08', 'fase 8 en main', 'blocked'],
    ['T-09', 'T-01, fase 8 en main', 'blocked'],
    ['T-10', 'B-01', 'blocked'],
    ['[T-11](tasks/gone.md)', 'T-01', 'blocked'],
    ['T-12', 'T-01', 'blocked'],
    ['T-13', 'T-05', 'blocked'],
    ['T-14', '', 'blocked'],
    ['T-15', 'T-15', 'blocked'],
    ['T-16', 'T-01', 'needs you'],
  ];
  const table = (list) => `# Checkout\n\n## Phases and tasks\n| Task | Depends on | Status |\n|---|---|---|\n${
    list.map((row) => `| ${row.join(' | ')} |`).join('\n')}\n`;
  write(path.join(plan, 'ROADMAP.md'), table(rows));
  // B-01 is open, in another roadmap.
  write(path.join(root, 'acme-api', 'docs', 'other', 'ROADMAP.md'), table([['B-01', '', 'todo']]));
  const task = (name, header) => write(path.join(plan, 'tasks', `${name}.md`), `# ${name}\n\n${header}\n`);
  task('T-06', '- **Depends on:** T-01 · **Gate:** none · **Review tier:** read');
  task('T-07', '- **Gate:** the user signs off the copy');
  task('T-12', '- **Gate:** none');
  // There, but not to be read. Root reads it anyway.
  const locked = process.getuid?.() !== 0;
  if (locked) fs.chmodSync(path.join(plan, 'tasks', 'T-12.md'), 0);
  else t.diagnostic('running as root: the unreadable task file is not covered');
  const idle = path.join(root, 'acme-web', 'plan', 'ROADMAP.md');
  write(idle, table([['T-01', '', 'todo'], ['T-02', 'T-01', 'blocked']]));

  const config = { ...loadConfig(home), notify: { states: ['blocked'], afterMinutes: 0 } };
  const db = await openIndex(home);
  reindex(db, config, [root], { prune: true });
  const roadmaps = loadRoadmaps(db, config);
  const waiting = (ref) => needsList(roadmaps.filter((r) => r.ref === ref), []).map((item) => item.id).sort();
  const expected = ['T-07', 'T-08', 'T-09', 'T-10', 'T-11', ...(locked ? ['T-12'] : []), 'T-13', 'T-14', 'T-15', 'T-16'];
  assert.deepEqual(waiting('acme-api/plan'), expected);

  // What is not an item is not told either.
  const told = dueNotifications(db, { sessions: [], roadmaps }, { config, now: Date.now() }).map((due) => due.key.split(':')[2]);
  assert.deepEqual(told.sort(), expected.filter((id) => id !== 'T-16'));

  const state = (ref) => roadmaps.find((r) => r.ref === ref).state;
  assert.deepEqual([waiting('acme-web/plan'), state('acme-web/plan')], [[], 'idle']);
  // Once what it waited for is there, it waits on you.
  write(idle, table([['T-01', '', 'integrated'], ['T-02', 'T-01', 'blocked']]));
  fs.utimesSync(idle, new Date(), new Date(Date.now() + 60_000));
  reindex(db, config, [root], { prune: true });
  assert.deepEqual(needsList(loadRoadmaps(db, config).filter((r) => r.ref === 'acme-web/plan'), []).map((i) => i.id), ['T-02']);
});

test('a roadmap is stuck only when neither its files nor its pull requests moved', async () => {
  const rows = ['| [T-02](tasks/T-02.md) Pay endpoint | acme-api | in progress | |'];
  const ws = await workspace(rows, { questions: [] });
  const old = new Date(Date.now() - 5 * DAY);
  for (const file of ['ROADMAP.md', 'tasks/T-02.md']) fs.utimesSync(path.join(ws.plan, file), old, old);
  reindex(ws.db, ws.config, [ws.root], { prune: true });
  const forget = () => ws.db.exec('DELETE FROM cache');

  const quiet = stubTools({ pulls: [pull(2, 'feat/pay', { updatedAt: old.toISOString() })] });
  const stuck = await fdeck(ws, quiet, 'stale', '--days', '3', '--json');
  assert.equal(stuck.code, 0);
  assert.partialDeepStrictEqual(JSON.parse(stuck.lines[0]), { ref: 'acme-api/plan', state: 'stuck', idleDays: 5 });
  assert.equal((await fdeck(ws, quiet, 'stale', '--days', '9')).code, 3);

  forget();
  const moved = await fdeck(ws, stubTools({ pulls: [pull(2, 'feat/pay')] }), 'stale', '--days', '3');
  assert.equal(moved.code, 3);
});

test('forgotten means merged and still here, or idle with no open pull request and no live session', async () => {
  const root = tempDir();
  const repo = repository(path.join(root, 'acme-api'));
  repo.commit(30);
  repo.git(30, 'branch', 'old-start');
  repo.branch('merged-commit', 20);
  repo.git(1, 'merge', '-q', '--no-ff', '-m', 'merge', 'merged-commit');
  repo.branch('merged-ff', 1);
  repo.git(1, 'merge', '-q', '--ff-only', 'merged-ff');
  repo.branch('squashed', 2);
  repo.branch('reused', 2);
  repo.branch('idle', 9);
  repo.branch('idle-open', 9);
  repo.branch('idle-busy', 9);
  repo.branch('recent', 1);
  // A pull request merged what was pushed, and a commit made after that was never pushed.
  repo.git(2, 'checkout', '-q', '-b', 'unpushed');
  const pushed = repo.commit(2);
  repo.commit(2);
  repo.git(2, 'checkout', '-q', 'main');
  repo.branch('forked', 1);
  repo.branch('no-oid', 1);
  // None of these two has a commit of its own: main holds their tips, which does not make them merged.
  const worktree = path.join(root, 'wt-fresh');
  repo.git(0, 'worktree', 'add', '-q', '-b', 'fresh-worktree', worktree, 'old-start');
  repo.git(0, 'branch', 'fresh');
  // Fast-forwarded to main's recent tip, still without a commit of its own: neither merged nor idle.
  repo.git(9, 'branch', 'only-forwarded', 'old-start');
  repo.git(9, 'checkout', '-q', 'only-forwarded');
  repo.git(9, 'merge', '-q', '--ff-only', 'main');
  repo.git(9, 'checkout', '-q', 'main');

  const rows = [{ path: repo.dir, name: 'acme-api', identity: 'acme', project: 'Acme', main: 1 }];
  const [read] = await readRepos(rows);
  const tip = (name) => read.branches.find((each) => each.name === name).sha;
  const merged = (number, name, headRefOid, ago = DAY) =>
    pull(number, name, { state: 'MERGED', mergedAt: new Date(Date.now() - ago).toISOString(), headRefOid });
  const data = {
    pulls: [
      merged(4, 'squashed', tip('squashed')),
      // Committed to after its pull request was merged.
      merged(5, 'reused', 'a'.repeat(40), 3 * DAY),
      pull(6, 'idle-open'),
      merged(7, 'unpushed', pushed),
      // A fork's pull request with the same branch name: its head is not here.
      merged(8, 'forked', 'f'.repeat(40)),
      // Cached before the head was asked for.
      merged(9, 'no-oid', undefined),
    ],
  };
  const session = (state) => ({ state, repo: 'acme-api', branch: 'idle-busy', lastEvent: new Date().toISOString() });
  const found = async (options) =>
    Object.fromEntries(
      (await forgottenBranches(read, { now: Date.now(), staleDays: 3, ...options })).map((b) => [b.branch, `${b.why}${b.prUnknown ? ' ?' : ''}`]),
    );

  assert.deepEqual(await found({ data, sessions: [session('waiting')] }), {
    'merged-commit': 'merged', 'merged-ff': 'merged', squashed: 'merged', idle: 'stale', 'old-start': 'stale',
  });
  assert.equal((await found({ data, sessions: [session('ended')] }))['idle-busy'], 'stale');
  // Without pull requests the idle ones still show, marked: one of them may have a pull request open.
  assert.partialDeepStrictEqual(await found({ data: { pulls: null } }), { idle: 'stale ?', 'idle-open': 'stale ?', 'merged-ff': 'merged' });
  assert.equal((await found({ data: { pulls: data.pulls, truncated: true } })).idle, 'stale ?');
});

test('a localci run matches by branch, else by a commit that is not on the default branch', async () => {
  const ws = await workspace(ROWS.slice(1, 2));
  const run = (id, sha, more = {}) => ({
    type: 'run', id, suite: 'web', kind: 'suite', state: 'failed', heads: [{ repo: 'acme/acme-api', sha }],
    created: id, started: 1000, finished: 131_000, tests: 42, passed: 40, failed: 2, ...more,
  });
  const tools = stubTools({
    pulls: [pull(2, 'feat/pay')],
    // The newer run is on a commit of main, which every branch holds.
    runs: [run(7, ws.tip, { affected: true }), run(8, ws.base, { suite: 'other' })],
    show: [
      { type: 'run', id: 7 },
      { type: 'failure', test: 'pays', title: 'pays a cart', file: 'e2e/pay.spec.ts', line: 12, message: 'expected 200', console: 'secret' },
    ],
  });
  const shown = await fdeck(ws, tools, 'show', 'T-02');
  assert.equal(shown.code, 0);
  assert.ok(shown.lines.includes('PR #2 open · checks: none'), shown.lines.join('\n'));
  assert.ok(shown.lines.includes('localci web failed · affected · suite · 2m10s · 40 passed, 2 failed'), shown.lines.join('\n'));
  assert.ok(shown.lines.includes('  first failure: pays a cart (e2e/pay.spec.ts:12): expected 200'));
  const json = await fdeck(ws, tools, 'show', 'T-02', '--json');
  assert.deepEqual(Object.keys(JSON.parse(json.lines[0]).localci.failure), ['title', 'file', 'line', 'message']);

  // In `waiting` it is a failing check of the open pull request, until the branch moves past the failed commit.
  assert.ok((await fdeck(ws, tools, 'waiting')).lines.some((line) => /failing .*T-02 .*PR #2: localci web$/.test(line)));
  ws.repo.git(0, 'checkout', '-q', 'feat/pay');
  ws.repo.commit(0);
  assert.ok(!(await fdeck(ws, tools, 'waiting')).lines.some((line) => line.startsWith('failing')));

  // A branch name only counts in its own repo, and an infrastructure failure is not a failing check.
  const named = (repo, more) => run(9, undefined, { heads: [{ repo, branch: 'feat/pay' }], ...more });
  assert.deepEqual(matchRuns([named('acme/acme-web')], { slug: 'acme/acme-api', branch: 'feat/pay' }), []);
  const ours = (more) => matchRuns([named('Acme/Acme-API', more)], { slug: 'acme/acme-api', branch: 'feat/pay' });
  assert.deepEqual(failingSuites(ours(), []), ['web']);
  assert.deepEqual(failingSuites(ours({ infra: 'no worker' }), []), []);
});

test('a pull request that is not listed is unknown', async () => {
  const ws = await workspace([...ROWS.slice(2), '| T-04 Elsewhere | acme-mobile | in progress | #4 |']);
  const shown = await fdeck(ws, stubTools(), 'show', 'T-03');
  assert.ok(shown.lines.includes('PR #3 unknown'), shown.lines.join('\n'));
  // Its row names a repo that is not indexed: the #4 of the roadmap's own repo is another pull request.
  ws.db.exec('DELETE FROM cache');
  const elsewhere = await fdeck(ws, stubTools({ pulls: [pull(4, 'feat/other')] }), 'show', 'T-04');
  assert.ok(elsewhere.lines.includes('PR #4 unknown'), elsewhere.lines.join('\n'));
});

test('a task with no PR column finds its pull request by the branch its Result says the worker used', () => {
  const repo = { identity: 'acme-api', name: 'acme-api', slug: 'acme/acme-api' };
  const task = { prs: [], detail: { branch: 'feat/planned', result: '**Branch to integrate:** `claude/worker-1a2b3c` · no remote' } };
  const pulls = [{ ...pull(8, 'claude/worker-1a2b3c'), state: 'MERGED' }, pull(9, 'claude/other-4d5e6f')];
  attachPulls({ identity: repo.identity, tasks: [task], releases: [] }, new Map([[repo.identity, repo]]),
    new Map([[repo.identity, { pulls }]]));
  assert.deepEqual(task.pulls.map((p) => p.number), [8]);
});

test('a row worked straight on its base branch finds the pull request of that branch', () => {
  const repo = { identity: 'acme-api', name: 'acme-api', slug: 'acme/acme-api', path: '/acme/acme-api' };
  const merged = (number, head, base, mergedAt) => ({ ...pull(number, head), state: 'MERGED', baseRefName: base, mergedAt });
  const listed = [
    merged(8, 'feature/plan', 'develop', '2026-01-02T00:00:00Z'),
    merged(9, 'develop', 'main', '2026-01-03T00:00:00Z'),
  ];
  const straight = { branch: 'feature/plan', baseBranch: 'feature/plan' };
  const found = (detail, { status = 'integrated', pulls = listed, tips = [] } = {}) => {
    const task = { tid: 'T-01', status, prs: [], detail };
    attachPulls({ identity: repo.identity, tasks: [task], releases: [] }, new Map([[repo.identity, repo]]),
      new Map([[repo.identity, { pulls }]]), { trunkOf: () => 'main', tipsOf: () => tips });
    return [task.pulls.map((p) => p.number), landedByPull(task)];
  };
  assert.deepEqual(found(straight), [[8], true]);
  // The branch is shared: its merge does not close a row nobody says is done, nor any row while more is on its way.
  assert.deepEqual(found(straight, { status: 'todo' }), [[], false]);
  assert.deepEqual(found(straight, { pulls: [...listed, { ...pull(10, 'feature/plan'), baseRefName: 'develop' }] }), [[], false]);
  // The next phase goes on in the same branch: what was merged before it says nothing about it.
  const phaseOne = [{ ...listed[0], headRefOid: 'aaa' }, listed[1]];
  assert.deepEqual(found(straight, { pulls: phaseOne, tips: ['aaa'] }), [[8], true]);
  assert.deepEqual(found(straight, { pulls: phaseOne, tips: ['bbb', 'aaa'] }), [[], false]);
  // A worker that used a branch of its own after all: that pull request is the row's, also while the release one is open.
  const worker = { ...straight, result: '**Branch to integrate:** `claude/worker-1a2b3c`' };
  const release = { ...pull(10, 'feature/plan'), baseRefName: 'develop' };
  assert.deepEqual(found(worker, { pulls: [merged(7, 'claude/worker-1a2b3c', 'feature/plan', '2026-01-01T00:00:00Z'), release] }), [[7], false]);
  // A branch of its own still has to go into the base its task file names.
  assert.deepEqual(found({ branch: 'feature/plan', baseBranch: 'release/other' }), [[], false]);
});

test('a merged pull request has landed once it, or the release branch it went into, is on the default branch', () => {
  const api = { identity: 'acme-api', name: 'acme-api', slug: 'acme/acme-api', path: '/acme/acme-api' };
  const web = { identity: 'acme-web', name: 'acme-web', slug: 'acme/acme-web', path: '/acme/acme-web' };
  const all = new Map([[api.identity, api], [web.identity, web]]);
  const merged = (number, head, base, mergedAt) => ({ ...pull(number, head), state: 'MERGED', baseRefName: base, mergedAt });
  const landedWith = (pulls, row = {}, trunkOf = (repo) => (repo === api ? 'main' : 'develop')) => {
    const task = { tid: 'T-01', status: 'in progress', prs: [{ label: '#8' }], detail: null, ...row };
    attachPulls({ identity: api.identity, tasks: [task], releases: [] }, all,
      new Map([[api.identity, { pulls }], [web.identity, { pulls }]]), { trunkOf });
    return [task.pulls[0].landed, landedByPull(task)];
  };
  const task = merged(8, 'feat/x', 'release/plan', '2026-01-02T00:00:00Z');
  assert.deepEqual(landedWith([merged(8, 'feat/x', 'main', '2026-01-02T00:00:00Z')]), [true, true]);
  // Named by its link, in a repo with another default branch.
  const elsewhere = { repo: 'acme-web', prs: [{ url: 'https://github.com/acme/acme-web/pull/8' }] };
  assert.deepEqual(landedWith([merged(8, 'feat/x', 'develop', '2026-01-02T00:00:00Z')], elsewhere), [true, true]);
  // In a release branch: only once a later pull request took that branch to the default one.
  assert.deepEqual(landedWith([task]), [false, false]);
  assert.deepEqual(landedWith([task, { ...pull(9, 'release/plan'), baseRefName: 'main' }]), [false, false]);
  assert.deepEqual(landedWith([task, merged(9, 'release/plan', 'main', '2026-01-01T00:00:00Z')]), [false, false]);
  assert.deepEqual(landedWith([task, merged(9, 'release/plan', 'main', '2026-01-03T00:00:00Z')]), [true, true]);
  // A checkout that does not record its default branch: unknown, so nothing is closed.
  assert.deepEqual(landedWith([merged(8, 'feat/x', 'main', '2026-01-02T00:00:00Z')], {}, () => null), [null, false]);
});

test('a row found by branch in two repos says nothing of a merge while one repo is unread or truncated', () => {
  const api = { identity: 'acme-api', name: 'acme-api', slug: 'acme/acme-api' };
  const web = { identity: 'acme-web', name: 'acme-web', slug: 'acme/acme-web' };
  const all = new Map([[api.identity, api], [web.identity, web]]);
  const merged = { ...pull(8, 'feat/x'), state: 'MERGED' };
  const conflictWith = (webData) => {
    const task = { tid: 'T-01', status: 'in progress', repo: 'acme-api, acme-web', prs: [], detail: { branch: 'feat/x' } };
    attachPulls({ identity: api.identity, tasks: [task], releases: [] }, all,
      new Map([[api.identity, { pulls: [merged] }], [web.identity, webData]]));
    return [conflictOf(task), task.pulls.length, task.prKnown];
  };
  assert.deepEqual(conflictWith({ pulls: [] }), ['merged', 1, true]);
  assert.deepEqual(conflictWith({ pulls: null, error: 'gh is down' }), [null, 1, true]);
  const full = Array.from({ length: 100 }, (_, i) => pull(100 + i, `other-${i}`));
  assert.deepEqual(conflictWith({ pulls: full, truncated: true }), [null, 1, true]);
  // A merge found in a list that was cut is still a merge.
  const one = { tid: 'T-01', status: 'in progress', prs: [], detail: { branch: 'feat/x' } };
  attachPulls({ identity: api.identity, tasks: [one], releases: [] }, all, new Map([[api.identity, { pulls: [merged], truncated: true }]]));
  assert.equal(conflictOf(one), 'merged');
});

test('without gh there is one warning, without localci none, and the roadmap items still show', async () => {
  const ws = await workspace();
  const other = repository(path.join(ws.root, 'acme-web'), { origin: 'https://github.com/acme/acme-web.git' });
  write(path.join(other.dir, 'plan', 'ROADMAP.md'), roadmapText(['| T-09 b | | todo | |']));
  reindex(ws.db, ws.config, [ws.root], { prune: true });
  const env = { PATH: onlyGit() };
  // Twice: the second time the failure comes from the cache.
  for (let i = 0; i < 2; i++) {
    const run = await fdeck(ws, env, 'waiting');
    assert.equal(run.code, 0);
    assert.deepEqual(run.errors, [
      'fdeck: gh: pull requests unknown in 2 repos (gh is not installed)',
    ]);
    assert.ok(run.lines.some((line) => line.startsWith('blocked    acme-api/plan:T-01')));
  }
});

test('a failing gh is not called again within the window, and says so each time', async () => {
  const ws = await workspace();
  const tools = stubTools({ ghExit: 4 });
  for (let i = 0; i < 2; i++) {
    const run = await fdeck(ws, tools, 'waiting');
    assert.equal(run.code, 0);
    assert.deepEqual(run.errors, ['fdeck: gh: pull requests unknown (gh is not logged in: run gh auth login)']);
  }
  assert.equal(tools.calls(), 1);
});

test('commands run at the same time make one gh call per repo, and so does the next one', async () => {
  const ws = await workspace();
  const tools = stubTools({ pulls: [pull(2, 'feat/pay', { statusCheckRollup: [check('lint', 'FAILURE', '')] })], ghDelay: 1 });
  const waiting = () =>
    promisify(execFile)(process.execPath, [BIN, 'waiting'], {
      env: { FLIGHTDECK_HOME: ws.home, PATH: tools.PATH, FLIGHTDECK_DEBUG: 'gh' },
    });
  const both = await Promise.all([waiting(), waiting(), waiting()]);
  assert.equal(tools.calls(), 1);
  // The ones that did not call waited for the answer instead of reporting nothing.
  both.forEach(({ stdout }) => assert.match(stdout, /PR #2: lint/));
  assert.equal(both.filter(({ stderr }) => stderr.includes('debug gh')).length, 1);
  assert.doesNotMatch((await waiting()).stderr, /debug gh/);
  assert.equal(tools.calls(), 1);
});

test('disk counts nested worktrees once, and only ignored build folders as build output', async () => {
  const dir = path.join(tempDir(), 'acme-api');
  const repo = repository(dir);
  write(path.join(dir, '.gitignore'), 'node_modules/\nwt/\n');
  // `build` holds sources here: the name alone does not make it build output.
  write(path.join(dir, 'build', 'release.sh'), 'x'.repeat(400_000));
  repo.git(0, 'add', '.');
  repo.commit(0);
  write(path.join(dir, 'packages', 'web', 'node_modules', 'dep.js'), 'x'.repeat(1_000_000));
  const nested = path.join(dir, 'wt', 'feature');
  repo.git(0, 'worktree', 'add', '-q', '-b', 'feature', nested);
  write(path.join(nested, 'node_modules', 'big.js'), 'x'.repeat(8_000_000));

  const options = { buildDirs: ['node_modules', 'build'], worktrees: [dir, nested] };
  const outer = await measureWorktree(dir, options);
  assert.deepEqual(outer.buildDirs, [path.join('packages', 'web', 'node_modules')]);
  assert.ok(outer.buildBytes >= 1_000_000 && outer.buildBytes < 1_500_000, String(outer.buildBytes));
  assert.ok(outer.bytes >= 1_400_000 && outer.bytes < 5_000_000, String(outer.bytes));
  const inner = await measureWorktree(nested, options);
  assert.ok(inner.bytes >= 8_000_000 && inner.buildBytes >= 8_000_000, String(inner.bytes));
});

test('a session reaches waiting: its question, and a pull request only gh knows makes its task ready', async () => {
  const ws = await workspace(['| [T-02](tasks/T-02.md) Pay endpoint | acme-api | in progress | |'], { questions: [] });
  // A pull request whose head is the worker's own branch, not the one the task file names.
  const tools = stubTools({ pulls: [pull(2, 'claude/pay-1a2b')] });
  const env = { PATH: tools.PATH, FLIGHTDECK_DESKTOP_SESSIONS: path.join(ws.home, 'no-desktop') };
  const checkout = path.join(tempDir(), 'pay-1a2b');
  ws.repo.git(0, 'worktree', 'add', '-q', '-b', 'claude/pay-1a2b', checkout);
  const session = (id, over) => write(path.join(ws.home, 'sessions', `claude-${id}.json`), JSON.stringify({
    tool: 'claude', sessionId: id, state: 'waiting', reason: null, pending: false, askedFlag: false,
    since: new Date().toISOString(), lastEvent: new Date().toISOString(), cwd: checkout, title: 'T-02 Pay endpoint', ...over,
  }));
  const json = async (...argv) => (await fdeck(ws, env, ...argv, '--json')).lines.map((line) => JSON.parse(line));

  // The first command, with nothing cached yet.
  session('worker', {});
  assert.partialDeepStrictEqual(await json('waiting'), [{ kind: 'ready', id: 'T-02', pr: 2 }]);
  assert.partialDeepStrictEqual(await json('sessions'), [{ state: 'waiting', reason: 'done', task: 'T-02', pr: 2 }]);
  assert.ok((await json('sessions')).every((s) => !('identity' in s)));

  session('worker', { reason: 'asked' });
  assert.partialDeepStrictEqual(await json('waiting'), [{ kind: 'session', status: 'asked', id: 'T-02' }]);

  // A loose session outside `--root` is not that root's business.
  session('worker', { reason: 'asked', cwd: tempDir(), title: 'Elsewhere' });
  assert.equal((await json('waiting')).filter((item) => item.kind === 'session').length, 1);
  assert.equal((await json('waiting', '--root', ws.root)).filter((item) => item.kind === 'session').length, 0);
});

test('the branch checked out in the main checkout is never forgotten, whatever the default branch looks like', async () => {
  const root = tempDir();
  const repo = repository(path.join(root, 'acme-api'));
  repo.commit(40);
  // A repository made here, with no origin/HEAD: `main` is guessed as the default, but the work is on `develop`.
  repo.git(40, 'checkout', '-q', '-b', 'develop');
  repo.commit(30);
  repo.branch('old-feature', 30);
  repo.git(30, 'checkout', '-q', 'develop');
  const linked = path.join(root, 'wt-linked');
  repo.git(30, 'worktree', 'add', '-q', '-b', 'linked-old', linked, 'main');
  const [read] = await readRepos([{ path: repo.dir, name: 'acme-api', identity: 'acme', project: 'Acme', main: 1 }]);
  const found = await forgottenBranches(read, { now: Date.now(), staleDays: 3 });
  assert.equal(found.some((item) => item.branch === 'develop'), false);
  assert.equal(found.some((item) => item.worktree === repo.dir), false);
  assert.equal(found.find((item) => item.branch === 'old-feature')?.worktree, null);
  assert.equal(found.find((item) => item.branch === 'linked-old')?.worktree, linked);
});

const HOUR = 60 * 60 * 1000;

// Every entry whose key matches, or all of them, as if read an hour earlier: past its window, still there.
const expire = (db, like = '%') => db.prepare('UPDATE cache SET fetched_at = fetched_at - ? WHERE key LIKE ?').run(HOUR, like);

// `gh` that lists `pulls`, unless broken, and answers for a run's jobs from `jobs`, failing for any other run. It
// counts the calls of each kind apart.
function stubGhRuns(pulls, jobs = {}) {
  const dir = tempDir();
  write(path.join(dir, 'pulls.json'), JSON.stringify(pulls));
  const answer = (runId, list) => write(path.join(dir, `run-${runId}.json`), JSON.stringify({ jobs: list }));
  Object.entries(jobs).forEach(([runId, list]) => answer(runId, list));
  write(path.join(dir, 'gh'), `#!/bin/sh
if [ "$1" = api ]; then
  echo "$2" >> '${dir}/api.calls'
  id=\${2#*actions/runs/}
  /bin/cat "${dir}/run-\${id%%/*}.json" 2>/dev/null || { echo 'HTTP 404' >&2; exit 1; }
  exit 0
fi
[ -f '${dir}/broken' ] && { echo 'gh is down' >&2; exit 1; }
/bin/cat '${dir}/pulls.json'
`);
  fs.chmodSync(path.join(dir, 'gh'), 0o755);
  const log = path.join(dir, 'api.calls');
  const apiCalls = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n') : []);
  const broken = (on) => (on ? write(path.join(dir, 'broken'), '') : fs.rmSync(path.join(dir, 'broken'), { force: true }));
  return { PATH: `${dir}:${onlyGit()}`, apiCalls, answer, broken };
}

const collect = (ws, env, more = {}) => {
  const now = Date.now();
  return collectSignals(ws.db, ws.config, loadRoadmaps(ws.db, ws.config, { now }), { env, home: ws.home, now, ...more });
};

test('last good value stays, apart and with its time, through later failures', async () => {
  const db = await openIndex(tempDir());
  const read = (result) => cached(db, 'gh:acme', { ttlMs: 0, fetch: async () => result });
  const first = await read({ value: ['one'] });
  assert.deepEqual([first.value, first.error, first.last], [['one'], null, null]);
  const last = { value: ['one'], at: first.fetchedAt };
  for (const error of ['down', 'still down']) {
    const failed = await read({ error });
    for (const entry of [failed, peek(db, 'gh:acme'), await cached(db, 'gh:acme', { ttlMs: 0, cacheOnly: true })]) {
      assert.deepEqual([entry.value, entry.error, entry.last], [null, error, last]);
    }
    // An fdeck from before this column, still running, reads `value` whatever the error says.
    assert.equal(db.prepare('SELECT value FROM cache WHERE key = ?').get('gh:acme').value, null);
  }
  assert.deepEqual((await read({ value: ['two'] })).last, null);

  // That older fdeck writes `value` and leaves `value_at` behind: the time of what it wrote is its row's.
  db.prepare("UPDATE cache SET value = '[\"old writer\"]', fetched_at = 5000 WHERE key = 'gh:acme'").run();
  put(db, 'gh:acme', { error: 'down' });
  assert.deepEqual(peek(db, 'gh:acme').last, { value: ['old writer'], at: 5000 });
  // And its failure wipes `value` alone.
  put(db, 'gh:acme', { value: ['three'] }, 7000);
  db.prepare("UPDATE cache SET value = NULL, error = 'old failure' WHERE key = 'gh:acme'").run();
  assert.equal(peek(db, 'gh:acme').last, null);
});

test('last good time: an index at migration 005 upgrades, and its good entries gain it', async () => {
  const home = tempDir();
  const old = new DatabaseSync(path.join(home, 'index.sqlite'));
  for (const name of ['001-roadmaps', '002-sessions', '003-cache', '004-snoozes', '005-closed-sessions']) {
    old.exec((await import(`../src/index/migrations/${name}.mjs`)).default);
  }
  old.exec('PRAGMA user_version = 5');
  old.exec("INSERT INTO cache (key, fetched_at, value, error) VALUES ('good', 1000, '[1]', NULL), ('bad', 2000, NULL, 'down')");
  old.close();
  const db = await openIndex(home);
  assert.equal(peek(db, 'bad').last, null);
  put(db, 'good', { error: 'down' }, 3000);
  assert.deepEqual(peek(db, 'good').last, { value: [1], at: 1000 });
  assert.equal(db.prepare("SELECT value_at FROM cache WHERE key = 'good'").get().value_at, 1000);
});

test('stale pull requests show with their time while gh fails, and decide nothing', async () => {
  const ws = await workspace(ROWS, { release: '<!-- Release PR: release/checkout-p1 → main -->' });
  const failed = { statusCheckRollup: [check('lint', 'FAILURE', '')] };
  const tools = stubGhRuns([
    pull(2, 'feat/pay', failed), pull(3, 'feat/receipts'), pull(9, 'release/checkout-p1', failed),
  ]);
  const items = async () => {
    const { roadmaps } = await collect(ws, tools);
    const [roadmap] = roadmaps;
    const task = roadmap.tasks.find((t) => t.tid === 'T-03');
    roadmap.sessions = [{ state: 'ended', reason: null, task, roadmap }];
    const tasks = Object.fromEntries(roadmap.tasks.map((t) => [t.tid, t]));
    return { roadmap, tasks, needs: needsList(roadmaps, []).map((i) => `${i.status ?? i.kind} ${i.id ?? i.pr ?? '-'}`) };
  };
  const fresh = await items();
  assert.deepEqual(fresh.needs, ['blocked T-01', 'ready T-03', 'failing T-02', 'failing 9']);
  assert.deepEqual([fresh.tasks['T-02'].stalePulls, fresh.roadmap.staleReleasePulls], [[], []]);

  expire(ws.db, 'gh:%');
  const at = ws.db.prepare("SELECT fetched_at FROM cache WHERE key LIKE 'gh:%'").get().fetched_at;
  tools.broken(true);
  const down = await items();
  const asOf = new Date(at).toISOString();
  const dated = (list) => list.map((p) => [p.number, p.asOf]);
  assert.deepEqual(dated(down.tasks['T-02'].stalePulls), [[2, asOf]]);
  assert.deepEqual(dated(down.tasks['T-03'].stalePulls), [[3, asOf]]);
  assert.deepEqual(dated(down.roadmap.staleReleasePulls), [[9, asOf]]);
  assert.deepEqual(down.needs, ['blocked T-01']);

  const shown = await fdeck(ws, tools, 'show', 'T-02');
  assert.ok(shown.lines.includes('PR unknown'), shown.lines.join('\n'));
  assert.ok(shown.lines.includes(`PR #2 open · checks: 1 failing: lint · as of ${localTime(at)}`), shown.lines.join('\n'));
  assert.ok(shown.errors.includes(`fdeck: gh: pull requests unknown (gh is down), last read ${localTime(at)}`), shown.errors.join('\n'));
  const [json] = (await fdeck(ws, tools, 'show', 'T-02', '--json')).lines.map((line) => JSON.parse(line));
  assert.deepEqual([json.pulls, dated(json.stalePulls)], [[], [[2, asOf]]]);
  assert.ok(!('body' in json.stalePulls[0]) && !('identity' in json.stalePulls[0]));

  // What decides reads these, and they are what they would be had gh never answered.
  ws.db.exec('DELETE FROM cache');
  const never = await items();
  const decides = ({ tasks, roadmap }) => [Object.values(tasks).map((t) => [t.pulls, t.prKnown]), roadmap.releasePulls, roadmap.ghKnown];
  assert.deepEqual(decides(down), decides(never));
  assert.deepEqual([never.tasks['T-02'].stalePulls, never.roadmap.staleReleasePulls], [[], []]);
});

test('stale pull requests or fresh, one that is not open lists no checks', async () => {
  const ws = await workspace(ROWS.slice(2));
  const merged = pull(3, 'feat/receipts', { state: 'MERGED', statusCheckRollup: [check('lint', 'FAILURE', '')] });
  const shown = await fdeck(ws, stubGhRuns([merged]), 'show', 'T-03');
  assert.ok(shown.lines.includes('PR #3 merged'), shown.lines.join('\n'));
});

test('a pull request only a session found is marked as such, and show never prints the mark', async () => {
  const ws = await workspace(['| [T-02](tasks/T-02.md) Pay endpoint | acme-api | in progress | |']);
  const env = { ...stubGhRuns([pull(2, 'claude/pay-1a2b')]), FLIGHTDECK_DESKTOP_SESSIONS: path.join(ws.home, 'no-desktop') };
  const checkout = path.join(tempDir(), 'pay-1a2b');
  ws.repo.git(0, 'worktree', 'add', '-q', '-b', 'claude/pay-1a2b', checkout);
  write(path.join(ws.home, 'sessions', 'claude-worker.json'), JSON.stringify({
    tool: 'claude', sessionId: 'worker', state: 'waiting', reason: null, pending: false, askedFlag: false,
    since: new Date().toISOString(), lastEvent: new Date().toISOString(), cwd: checkout, title: 'T-02 Pay endpoint',
  }));
  const { roadmaps } = await collect(ws, env);
  assert.deepEqual(roadmaps[0].tasks[0].pulls.map((p) => [p.number, p.viaSession]), [[2, true]]);
  const [json] = (await fdeck(ws, env, 'show', 'T-02', '--json')).lines.map((line) => JSON.parse(line));
  assert.deepEqual(json.pulls.map((p) => [p.number, 'viaSession' in p]), [[2, false]]);
});

test('a row that contradicts its pull requests says so, and changes neither its state nor the items', async () => {
  const link = (number) => `[#${number}](https://github.com/acme/acme-api/pull/${number})`;
  // Each row: its id, its status, its pull requests and the conflict it should read.
  const cases = [
    ['T-01', 'in progress', [1], 'merged'],
    ['T-02', 'blocked', [2], 'open'],
    ['T-03', 'todo', [3], 'open'],
    ['T-04', 'changes asked', [4, 5], null],
    ['T-05', 'ready', [6], 'merged'],
    // #999 is not listed: it may well be open.
    ['T-06', 'blocked', [7, 999], null],
    ['T-07', 'merged', [8], null],
    ['T-08', 'integrated', [10], null],
    ['T-09', 'needs you', [11], null],
    ['T-10', 'in progress', [12], null],
    ['T-11', 'todo', [13], null],
    ['T-12', 'blocked', [14, 15], 'open'],
    ['T-13', 'changes asked', [16], 'merged'],
  ];
  const ws = await workspace(cases.map(([id, status, prs]) => `| ${id} Work | acme-api | ${status} | ${prs.map(link).join(' ')} |`),
    { questions: [] });
  const merged = { state: 'MERGED' };
  const tools = stubGhRuns([
    pull(1, 'a', merged), pull(2, 'b', { statusCheckRollup: [check('lint', 'FAILURE', '')] }), pull(3, 'c'),
    pull(4, 'd', merged), pull(5, 'e'), pull(6, 'f', merged), pull(7, 'g', merged), pull(8, 'h', merged),
    pull(10, 'i', merged), pull(11, 'j', merged), pull(12, 'k'), pull(13, 'l', { state: 'CLOSED' }),
    pull(14, 'm', merged), pull(15, 'n'), pull(16, 'o', merged),
  ]);
  const read = async () => {
    const { roadmaps } = await collect(ws, tools);
    return {
      state: roadmaps[0].state,
      conflicts: Object.fromEntries(roadmaps[0].tasks.map((t) => [t.tid, conflictOf(t)])),
      items: needsList(roadmaps, []),
    };
  };
  const expected = Object.fromEntries(cases.map(([id, , , conflict]) => [id, conflict]));
  const fresh = await read();
  assert.deepEqual(fresh.conflicts, expected);
  // The item a row already has carries it; a merged or an open pull request makes no item of its own.
  assert.deepEqual(fresh.items.map((i) => `${i.kind} ${i.id} ${i.conflict}`), [
    'task T-02 open', 'task T-04 null', 'task T-06 null', 'task T-09 null', 'task T-12 open', 'task T-13 merged',
    'check T-02 open',
  ]);

  const lines = async (...argv) => (await fdeck(ws, tools, ...argv)).lines;
  const json = async (...argv) => (await lines(...argv, '--json')).map((line) => JSON.parse(line));
  assert.equal((await json('show', 'T-01'))[0].conflict, 'merged');
  const rows = (await json('show', 'acme-api/plan')).filter((o) => o.type === 'task-row');
  assert.deepEqual(Object.fromEntries(rows.map((r) => [r.id, r.conflict])), expected);
  assert.equal((await lines('show', 'T-01'))[1], 'in progress · acme-api/plan (PR merged)');
  const shown = await lines('show', 'acme-api/plan', '--all');
  assert.equal(shown.find((line) => line.includes('T-02 ')), `  T-02   blocked  Work · PR ${pull(2).url} (PR open)`);
  assert.equal(shown.find((line) => line.includes('T-04 ')), `  T-04   changes asked  Work · PR ${pull(4).url} ${pull(5).url}`);
  const waiting = await lines('waiting', '--all');
  assert.ok(waiting.includes('blocked    acme-api/plan:T-02  Work (PR open)'), waiting.join('\n'));
  assert.ok(waiting.includes('failing    acme-api/plan:T-02  PR #2: lint (PR open)'), waiting.join('\n'));
  assert.equal((await json('waiting')).find((i) => i.id === 'T-13').conflict, 'merged');

  // A pull request that only a session found says nothing about the row.
  const found = (state) => ({ state, viaSession: true });
  assert.equal(conflictOf({ status: 'blocked', pulls: [found('OPEN')] }), null);
  assert.equal(conflictOf({ status: 'todo', pulls: [found('MERGED')] }), null);
  assert.equal(conflictOf({ status: 'todo', pulls: [{ state: 'MERGED' }, found('OPEN')] }), 'merged');

  // With gh down, what it said before is only there to be shown: no conflict, the same rows and the same state.
  expire(ws.db, 'gh:%');
  tools.broken(true);
  const down = await read();
  assert.deepEqual(down.conflicts, Object.fromEntries(cases.map(([id]) => [id, null])));
  assert.equal(down.state, fresh.state);
  assert.deepEqual(down.items.map((i) => `${i.kind} ${i.id}`),
    fresh.items.filter((i) => i.kind === 'task').map((i) => `${i.kind} ${i.id}`));
});

// A check run that failed after `seconds`, as job `jobId` of run `runId`.
const quick = (name, seconds, runId, jobId) => ({
  ...check(name, 'FAILURE', '2026-01-01T00:00:00.000Z'),
  completedAt: new Date(Date.parse('2026-01-01T00:00:00Z') + seconds * 1000).toISOString(),
  detailsUrl: `https://github.com/acme/acme-api/actions/runs/${runId}/job/${jobId}`,
});
const jobOf = (id, steps = []) => ({ id, status: 'completed', steps });

test('a check that never started is told apart from a failure, asking about each run once', async () => {
  const ws = await workspace(ROWS.slice(1, 2), { questions: [] });
  const rollup = [
    quick('empty', 3, 1, 11),
    quick('ran', 2, 1, 12),
    quick('steps-not-said', 2, 1, 13),
    quick('unanswered', 2, 2, 21),
    quick('slow', 11, 3, 31),
    quick('at-the-limit', 10, 4, 41),
    { ...quick('elsewhere', 2, 5, 51), detailsUrl: 'https://github.com/globex/globex-api/actions/runs/5/job/51' },
    check('no-link', 'FAILURE', '2026-01-01T00:00:00Z'),
  ];
  const tools = stubGhRuns(
    [
      pull(2, 'feat/pay', { statusCheckRollup: rollup }),
      pull(5, 'feat/closed', { state: 'CLOSED', statusCheckRollup: [quick('old', 2, 6, 61)] }),
    ],
    {
      1: [jobOf(11), jobOf(12, [{ name: 'test' }]), { id: 13, status: 'completed' }],
      3: [jobOf(31)], 4: [jobOf(41)], 5: [jobOf(51)], 6: [jobOf(61)],
    },
  );
  const asked = () => tools.apiCalls().map((url) => Number(url.match(/runs\/(\d+)/)[1])).sort();
  const { roadmaps, pulls, warnings } = await collect(ws, tools);
  const [open, closed] = [...pulls.values()][0].pulls.map((p) => p.checks);
  assert.deepEqual(open.notStarted, ['empty', 'at-the-limit']);
  assert.deepEqual(open.failing, ['ran', 'steps-not-said', 'unanswered', 'slow', 'elsewhere', 'no-link']);
  assert.deepEqual([closed.failing, closed.notStarted], [['old'], []]);
  assert.deepEqual(asked(), [1, 2, 4]);
  assert.equal(tools.apiCalls()[0].replace(/runs\/\d+/, 'runs/N'), 'repos/{owner}/{repo}/actions/runs/N/jobs?per_page=100');
  assert.deepEqual(needsList(roadmaps, []).map((i) => i.checks), [open.failing]);
  assert.equal(warnings.at(-1), 'gh: 2 checks never started in acme-api (PR #2)');

  // The next window lists again: what was answered is not asked again.
  expire(ws.db, 'gh:%');
  await collect(ws, tools);
  assert.deepEqual(asked(), [1, 2, 4]);
  // A failed question is asked again after a while, unlike an answer.
  tools.answer(2, [jobOf(21)]);
  expire(ws.db);
  const later = await collect(ws, tools);
  assert.deepEqual(asked(), [1, 2, 2, 4]);
  assert.equal(later.warnings.at(-1), 'gh: 3 checks never started in acme-api (PR #2)');

  const shown = await fdeck(ws, tools, 'show', 'T-02');
  assert.match(shown.lines.join('\n'), /checks: 5 failing: .*, 3 never started: empty, unanswered, at-the-limit/);
});

test('show and project show warn about the repos they print, other commands about all', async () => {
  const ws = await workspace(ROWS.slice(1, 2), { questions: [] });
  const other = repository(path.join(ws.root, 'globex-api'), { origin: 'https://github.com/globex/globex-api.git' });
  other.commit(10);
  write(path.join(other.dir, 'docs', 'plan', 'ROADMAP.md'), roadmapText(['| T-07 Ship it | globex-api | in progress | |'], { questions: [] }));
  reindex(ws.db, ws.config, [ws.root], { prune: true });
  const tools = stubGhRuns([pull(2, 'feat/pay', { statusCheckRollup: [quick('empty', 3, 1, 11)] })], { 1: [jobOf(11), jobOf(12)], 2: [jobOf(21)] });
  // Each repo lists its own pull request, with a check that never started in its own run.
  const bin = tools.PATH.split(':')[0];
  const globex = pull(8, 'feat/ship', { url: 'https://github.com/globex/globex-api/pull/8',
    statusCheckRollup: [{ ...quick('empty', 3, 2, 21), detailsUrl: 'https://github.com/globex/globex-api/actions/runs/2/job/21' }] });
  write(path.join(bin, 'globex.json'), JSON.stringify([globex]));
  fs.writeFileSync(path.join(bin, 'gh'), fs.readFileSync(path.join(bin, 'gh'), 'utf8')
    .replace("/bin/cat '", `case "$PWD" in */globex-api) /bin/cat '${path.join(bin, 'globex.json')}'; exit 0 ;; esac\n/bin/cat '`));
  const never = (result) => result.errors.filter((line) => line.includes('never started'));

  const all = await fdeck(ws, tools, 'waiting');
  assert.deepEqual(never(all).map((line) => line.match(/in (\S+)/)[1]), ['acme-api', 'globex-api']);

  const shown = await fdeck(ws, tools, 'show', 'T-07');
  assert.deepEqual(never(shown).map((line) => line.match(/in (\S+)/)[1]), ['globex-api']);
  assert.equal((await fdeck(ws, tools, 'show', 'T-02')).errors.some((line) => line.includes('globex-api')), false);
  // The same, in the 10-line view of the other repo's roadmap.
  assert.deepEqual(never(await fdeck(ws, tools, 'board')).length, 2);
});

test('checks that never started ask about ten runs at most a query, and an answer kept is never crowded out', async () => {
  const ws = await workspace(ROWS.slice(1, 2));
  const ids = Array.from({ length: 12 }, (_, n) => n + 1);
  const tools = stubGhRuns(
    [pull(2, 'feat/pay', { statusCheckRollup: ids.map((n) => quick(`job-${n}`, 2, n, 100 + n)) })],
    Object.fromEntries(ids.map((n) => [n, [jobOf(100 + n)]])),
  );
  const checks = async () => [...(await collect(ws, tools)).pulls.values()][0].pulls[0].checks;
  const first = await checks();
  assert.deepEqual([tools.apiCalls().length, first.notStarted.length, first.failing.length], [10, 10, 2]);
  expire(ws.db, 'gh:%');
  const second = await checks();
  assert.deepEqual([tools.apiCalls().length, second.notStarted.length, second.failing.length], [12, 12, 0]);
});

test('a check that may have never started stays failing under cacheOnly, with no call to confirm it', async () => {
  const ws = await workspace(ROWS.slice(1, 2));
  const tools = stubGhRuns([pull(2, 'feat/pay', { statusCheckRollup: [quick('lint', 2, 1, 11)] })]);
  await collect(ws, tools);
  assert.equal(tools.apiCalls().length, 1);
  // gh would confirm it now, and every entry is past its window.
  tools.answer(1, [jobOf(11)]);
  expire(ws.db);
  const { pulls, warnings } = await collect(ws, tools, { cacheOnly: true });
  assert.deepEqual([...pulls.values()][0].pulls[0].checks.failing, ['lint']);
  assert.equal(tools.apiCalls().length, 1);
  assert.ok(!warnings.some((line) => line.includes('never started')));
});
