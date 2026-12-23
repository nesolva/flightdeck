// A served board over synthetic fixtures, for the UI smoke test (test/ui.spec.mjs) and for looking at the app by
// hand: `node test/ui/fixtures.mjs` prints the URL and serves until Ctrl-C. Nothing here comes from a real machine.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { main } from '../../src/cli/_main.mjs';
import { createDaemon } from '../../src/daemon/daemon.mjs';
import { runHook } from '../../src/hooks/run.mjs';
import { BLOCKS, DEFAULT_PAGES } from '../../src/index/pages.mjs';

const FIXTURES = fileURLToPath(new URL('../fixtures/roots/', import.meta.url));
const quiet = { write() {} };

// A worker on T-02 waiting for an answer, and a loose session asking for permission.
const SESSIONS = [
  { id: '0a0a0a0a-0000-4000-8000-000000000001', repo: 'acme-api', title: 'T-02 Pay endpoint', events: ['UserPromptSubmit', 'Stop'],
    stop: { last_assistant_message: 'Should the retry window be 24 hours?' } },
  { id: '0a0a0a0a-0000-4000-8000-000000000002', repo: 'acme-web', title: null, events: ['UserPromptSubmit', 'PermissionRequest'] },
];

// acme-pay: a real repository whose three tasks merged into main, each leaving its worktree with ignored build
// output, for closing from the app (T-08). Git runs without the user's config.
const GIT = execFileSync('/usr/bin/env', ['which', 'git']).toString().trim();
const CLOSABLE = { 'T-11': ['Receipt PDF', 'feat/receipt-pdf'], 'T-12': ['Refund mail', 'feat/refund-mail'], 'T-13': ['Tax lines', 'feat/tax-lines'] };

function closableRepo(dir) {
  const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 'Test',
    GIT_AUTHOR_EMAIL: 'test@example.com', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.com' };
  const git = (cwd, ...args) => execFileSync(GIT, ['-C', cwd, ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  fs.mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q', '-b', 'main');
  // One row still to do, so the phase stays open and its merged rows are listed.
  const rows = [...Object.entries(CLOSABLE).map(([id, [title]]) => `| [${id}](tasks/${id}.md) ${title} | acme-pay | merged | |`),
    '| T-14 Invoice export | acme-pay | todo | |'];
  write(path.join(dir, 'docs', 'plan', 'ROADMAP.md'),
    `# Receipts: roadmap\n\n## Phases and tasks\n| Task | Repo | Status | PR |\n|---|---|---|---|\n${rows.join('\n')}\n`);
  for (const [id, [title, branch]] of Object.entries(CLOSABLE)) {
    write(path.join(dir, 'docs', 'plan', 'tasks', `${id}.md`), `# ${id}: ${title}\n\n- **Branch:** ${branch} · **Base branch:** main\n`);
  }
  write(path.join(dir, '.gitignore'), 'node_modules/\n.claude/\n');
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', 'start');
  const worktrees = {};
  for (const [id, [, branch]] of Object.entries(CLOSABLE)) {
    const tree = path.join(dir, '.claude', 'worktrees', branch.slice(5));
    git(dir, 'worktree', 'add', '-q', '-b', branch, tree);
    write(path.join(tree, `${id}.txt`), `${id}\n`);
    git(tree, 'add', '.');
    git(tree, 'commit', '-q', '-m', id);
    write(path.join(tree, 'node_modules', 'pkg', 'index.js'), 'x'.repeat(300 * 1024));
    git(dir, 'merge', '-q', '--no-ff', '-m', `merge ${id}`, branch);
    worktrees[id] = tree;
  }
  return worktrees;
}

// globex-shop, only with `shop`: a roadmap with open questions, a `ready` row, rows that say less than their pull
// requests do, and merged and open pull requests with checks. A fake `gh` answers for it, until `breakGh()`.
const SHOP_URL = 'https://github.com/globex/globex-shop';
const SHOP_ROWS = [
  // [id, title, status, pull request]
  ['T-01', 'Cart badge', 'ready', null],
  ['T-02', 'Search box', 'todo', 2],
  ['T-03', 'Gift cards', 'blocked', 3],
  ['T-04', 'Order history', 'merged', 4],
  ['T-05', 'Coupons', 'in progress', 5],
];
const SHOP_PULLS = [
  // [number, state, the conclusion of its one check]
  [2, 'MERGED', 'SUCCESS'], [3, 'OPEN', 'SUCCESS'], [4, 'MERGED', 'FAILURE'], [5, 'OPEN', 'FAILURE'], [9, 'MERGED', 'FAILURE'],
];
// A session of one task each: the app can open them, since each has a desktop record (`DESKTOP`).
const SHOP_SESSIONS = ['T-03 Gift cards', 'T-05 Coupons'].map((title, at) => ({
  id: `0b0b0b0b-0000-4000-8000-00000000000${at + 1}`, repo: 'globex-shop', title, events: ['UserPromptSubmit', 'Stop'],
}));
// A loose session in globex-front waiting for a permission, so the project screen has something that waits on the user.
const PROJECT_SESSIONS = [
  { id: '0c0c0c0c-0000-4000-8000-000000000001', repo: 'globex-front', title: null, events: ['UserPromptSubmit', 'PermissionRequest'] },
];
// Session id to the name the Claude app knows it by. The loose session that asks for permission has none.
const DESKTOP = { [SESSIONS[0].id]: 'local_acme-pay-worker', [SHOP_SESSIONS[0].id]: 'local_globex-gifts', [SHOP_SESSIONS[1].id]: 'local_globex-coupons' };

// What Claude asks of the worker on T-02 in the acme-api repository (`ask`, below): a simple question, a multiple one and
// a simple one with room for another answer. Text and previews are plain data, as an agent sends them.
export const ASKED_SESSION = `claude:${SESSIONS[0].id}`;
export const QUESTIONS = [
  { question: 'Which retry window should the pay endpoint use?', header: 'Retries', multiSelect: false,
    options: [{ label: '24 hours', description: 'Matches the invoice cycle' }, { label: '48 hours', description: 'Gives the bank a weekend' }] },
  { question: 'Which receipts should carry the tax lines?', header: 'Tax', multiSelect: true,
    options: [{ label: 'Invoices' }, { label: 'Refunds', description: 'Only above 10 EUR' }, { label: 'Credit notes', preview: 'tax_lines: true\nround: half-even' }] },
  { question: 'Where should the retry job run?', multiSelect: false,
    options: [{ label: 'In the API process' }, { label: 'In a worker queue' }] },
];

// A `/api/board` payload with one roadmap in each state, plus an old `needs you` and an old `unparsed` one, and in Te
// esperan a gate, a parent with a nested child and a child on its own. For test/board-states.spec.mjs, which serves it
// in place of the server's: the states depend on dates and desktop records that are slow to build on disk.
export function statesBoard(now = Date.now()) {
  const at = (days, minutes = 0) => new Date(now - days * 86_400_000 - minutes * 60_000).toISOString();
  const card = (id, state, title, repo, extra = {}) => ({
    id, ref: `${repo}/${id}`, slug: id, state, title, repo, repos: [repo], project: repo.startsWith('acme') ? 'Acme' : 'Globex',
    updatedAt: at(0, 30), merged: 2, total: 5, inProgress: 0, questions: 0, error: null, quiet: null, phase: 'Phase 1: first',
    segments: ['merged', 'merged', 'in progress', 'todo', 'todo'], needsYou: 0, pinned: false, snoozed: false, sessions: [], ...extra,
  });
  const session = (id, title, repo, extra = {}) => ({
    id: `claude:${id}`, tool: 'claude', title, repo, project: repo.startsWith('acme') ? 'Acme' : 'Globex', branch: null,
    state: 'waiting', reason: 'asked', since: at(0, 12), lastEvent: at(0, 12), roadmap: null, task: null, ...extra,
  });
  const item = (extra) => ({
    id: null, conflict: null, roadmap: null, task: null, session: null, prUrl: null, openable: false, answerable: false,
    pinned: false, tool: null, ...extra,
  });
  const waits = (kind, status, roadmap, extra) => item({
    priority: kind === 'session' ? 1 : 2, kind, status, roadmap: roadmap.id, ref: roadmap.ref, project: roadmap.project, ...extra,
  });
  const cards = [
    card('invoices', 'needs you', 'Invoice export', 'acme-api', { needsYou: 1 }),
    card('checkout', 'in flight', 'Checkout v2', 'acme-web', { needsYou: 3 }),
    card('search', 'stuck', 'Search rewrite', 'globex-web',
      { updatedAt: at(20), quiet: { days: 20, inProgress: 5, withoutPull: 3, withoutSession: 4 } }),
    card('broken', 'unparsed', 'Mobile sync', 'globex-ios', { total: 0, merged: 0, segments: [], error: 'no task table' }),
    card('audit', 'unknown', 'Audit trail', 'acme-api'),
    card('loyalty', 'idle', 'Loyalty points', 'acme-web', { updatedAt: at(40), merged: 0, segments: ['todo', 'todo'], total: 2 }),
    card('billing-v1', 'replaced', 'Billing v1', 'acme-api', { updatedAt: at(9) }),
    card('onboarding', 'done', 'Onboarding', 'globex-web', { updatedAt: at(2), merged: 5, segments: Array(5).fill('merged') }),
    card('refunds', 'needs you', 'Refund rules', 'globex-web', { updatedAt: at(12), needsYou: 1 }),
    card('importer', 'unparsed', 'Catalog importer', 'acme-api', { updatedAt: at(15), total: 0, merged: 0, segments: [], error: 'no task table' }),
  ];
  const by = (id) => cards.find((c) => c.id === id);
  const dispatcher = session('p1', 'Release dispatcher', 'acme-web', { reason: 'idle', roadmap: 'acme-web/checkout' });
  const worker = session('c1', 'T-03 Pay button', 'acme-web', { roadmap: 'acme-web/checkout', task: 'T-03' });
  const lone = session('c2', 'Dependency bump', 'acme-api', { state: 'permission', reason: null, branch: 'chore/deps' });
  by('checkout').sessions.push(dispatcher, worker);
  const needsYou = [
    waits('session', 'permission', by('audit'), { tool: 'claude', session: lone.id, title: lone.title, roadmap: null, ref: null, openable: true }),
    waits('session', 'child asked', by('checkout'), { tool: 'claude', session: dispatcher.id, title: dispatcher.title, openable: true }),
    waits('session', 'asked', by('checkout'), { tool: 'claude', session: worker.id, id: 'T-03', task: 'checkout.T-03', title: 'T-03 Pay button',
      openable: true, parent: { id: 'p1', title: dispatcher.title } }),
    waits('gate', 'gate', by('checkout'), { id: 'T-04', task: 'checkout.T-04', title: 'Go live', gate: 'turn on the live payment keys' }),
    waits('task', 'needs you', by('invoices'), { id: 'T-02', task: 'invoices.T-02', title: 'Pick the export format' }),
    waits('task', 'blocked', by('refunds'), { id: 'T-01', task: 'refunds.T-01', title: 'Refund window' }),
  ];
  const pages = DEFAULT_PAGES.map((page) => ({ hidden: false, builtIn: true, changed: false, ...page, blocks: page.blocks.map((each) => ({ size: BLOCKS[each.block].size, options: {}, ...each })) }));
  return { version: 1, staleDays: 7, needsYou, questions: [], cards, loose: [lone], snoozed: [], pins: [], warnings: [], pages, plugins: [], tasks: [], results: [], events: [], folders: [], update: null };
}

const write = (file, text) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};

function shopRepo(root, { bin, base, desktop }) {
  const dir = path.join(root, 'globex-shop');
  write(path.join(dir, '.git', 'config'), `[remote "origin"]\n\turl = ${SHOP_URL}.git\n`);
  write(path.join(dir, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  const rows = SHOP_ROWS.map(([id, title, status, pr]) =>
    `| ${id} ${title} | globex-shop | — | ${status} | ${pr ? `[#${pr}](${SHOP_URL}/pull/${pr})` : ''} | |`);
  write(path.join(dir, 'docs', 'plan', 'ROADMAP.md'),
    '# Gift shop: roadmap\n\n## Phases and tasks\n' +
    `<!-- Release PR: release/storefront-p1 → main, ${SHOP_URL}/pull/9 -->\n` +
    '### Phase 1: storefront\n| Task | Repo | Depends on | Status | PR | Note |\n|---|---|---|---|---|---|\n' +
    `${rows.join('\n')}\n\n## Open questions\n- Which courier ships first?\n- Do gift cards expire?\n`);
  const pulls = SHOP_PULLS.map(([number, state, conclusion]) => ({
    number, state, title: `Change ${number}`, body: '', headRefName: number === 9 ? 'release/storefront-p1' : `feat/shop-${number}`,
    headRefOid: 'abc1234', baseRefName: 'main', isDraft: false, mergedAt: state === 'MERGED' ? '2026-01-10T10:00:00Z' : null,
    updatedAt: '2026-01-10T10:00:00Z', url: `${SHOP_URL}/pull/${number}`, reviewDecision: '',
    statusCheckRollup: [{ name: 'build', status: 'COMPLETED', conclusion }],
  }));
  const data = path.join(base, 'gh');
  write(path.join(data, 'pulls.json'), JSON.stringify(pulls));
  write(path.join(bin, 'gh'), `#!/bin/sh
[ -f '${data}/broken' ] && { echo 'gh is down' >&2; exit 1; }
case "$PWD" in */globex-shop) /bin/cat '${data}/pulls.json' ;; *) echo '[]' ;; esac
`);
  fs.chmodSync(path.join(bin, 'gh'), 0o755);
  for (const [id, name] of Object.entries(DESKTOP)) {
    write(path.join(desktop, 'a', `${name}.json`), JSON.stringify({ cliSessionId: id }));
  }
  return { breakGh: () => write(path.join(data, 'broken'), '') };
}

// `project`, only with that option: Storefront, a configured project of two real repositories with origins
// (globex-front: an uncommitted file, a commit ahead of its upstream, a roadmap and a session; globex-back: nothing
// else), and globex-tools, a real repository in no configured project. A fake `gh` answers `pr list --state open` per
// repository and `search prs`, with dates relative to now, until `breakGh()` (or from the start with `{ down: true }`).
const DAY_MS = 24 * 60 * 60 * 1000;
const STOREFRONT = 'Storefront';
const PROJECT_GIT_ENV = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.com', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.com' };

function realRepo(dir, origin) {
  fs.mkdirSync(dir, { recursive: true });
  const git = (...args) => execFileSync(GIT, ['-C', dir, ...args], { env: PROJECT_GIT_ENV, stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
  git('init', '-q', '-b', 'main');
  if (origin) git('remote', 'add', 'origin', origin);
  let n = 0;
  const commit = () => {
    write(path.join(dir, `file-${++n}.txt`), `${n}\n`);
    git('add', '.');
    git('commit', '-q', '-m', `change ${n}`);
    return git('rev-parse', 'HEAD');
  };
  return { git, commit };
}

function projectRepos(root, { bin, base, down, noRemote }) {
  const origin = (name) => `https://github.com/globex/${name}`;
  const front = realRepo(path.join(root, 'globex-front'), origin('globex-front'));
  const first = front.commit();
  front.git('config', 'branch.main.remote', 'origin');
  front.git('config', 'branch.main.merge', 'refs/heads/main');
  front.commit();
  front.git('update-ref', 'refs/remotes/origin/main', first);
  write(path.join(root, 'globex-front', 'untracked.txt'), 'wip\n');
  write(path.join(root, 'globex-front', 'docs', 'plan', 'ROADMAP.md'),
    '# Cart redesign: roadmap\n\n## Phases and tasks\n| Task | Repo | Status | PR |\n|---|---|---|---|\n' +
    '| [T-01](tasks/T-01.md) Cart badge | globex-front | in progress | |\n| [T-02](tasks/T-02.md) Empty cart | globex-front | todo | |\n');
  realRepo(path.join(root, 'globex-back'), origin('globex-back')).commit();
  realRepo(path.join(root, 'globex-tools'), origin('globex-tools')).commit();
  if (noRemote) realRepo(path.join(root, 'globex-local'), null).commit();

  const ago = (days) => new Date(Date.now() - days * DAY_MS - 3_600_000).toISOString();
  const pull = (repo, number, title, login, days, isDraft = false) => ({
    number, title, url: `${origin(repo)}/pull/${number}`, author: { login, is_bot: false }, isDraft, updatedAt: ago(days),
  });
  const data = path.join(base, 'gh-project');
  const open = {
    'globex-front': [pull('globex-front', 12, 'Cart badge count', 'mira-dev', 1), pull('globex-front', 9, 'Old checkout experiment', 'octo-dev', 30, true),
      pull('globex-front', 14, 'Empty cart copy', 'octo-dev', 3)],
    'globex-back': [],
    'globex-tools': [],
  };
  for (const [repo, list] of Object.entries(open)) write(path.join(data, `open-${repo}.json`), JSON.stringify(list));
  const asked = { ...pull('globex-back', 7, 'Retry the payment webhook', 'kai-dev', 2), repository: { nameWithOwner: 'globex/globex-back' } };
  write(path.join(data, 'search.json'), JSON.stringify([asked]));
  if (down) write(path.join(data, 'broken'), '');
  write(path.join(bin, 'gh'), `#!/bin/sh
[ -f '${data}/broken' ] && { echo 'gh is down' >&2; exit 1; }
case "$1 $2" in
  'search prs') /bin/cat '${data}/search.json' ;;
  'pr list') /bin/cat "${data}/open-\${PWD##*/}.json" 2>/dev/null || echo '[]' ;;
esac
`);
  fs.chmodSync(path.join(bin, 'gh'), 0o755);
  return { name: STOREFRONT, breakGh: () => write(path.join(data, 'broken'), '') };
}

async function hook(env, event, body) {
  await runHook(['claude', event], { env, stdin: Readable.from([JSON.stringify(body)]) });
}

// `config`: keys added to the fixture's config.json. FLIGHTDECK_TEST_STILL=1 turns both animated-glass switches off,
// so the T-07 smoke can run against the static glass too.
// `shop`: adds globex-shop (above), its fake gh and the desktop records.
// `project`: adds the project of `projectRepos` (above); `true`, or `{ down: true }` for a gh that fails from the start,
// or `{ noRemote: true }` for a third repo, globex-local, with no remote.
export async function startFixtureBoard({ config = {}, shop: withShop = false, project: withProject = false } = {}) {
  if (withShop && withProject) throw new Error('shop and project each bring their own gh: use one');
  const still = process.env.FLIGHTDECK_TEST_STILL === '1' ? { appearance: { animateHeaders: false, animateCards: false } } : {};
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fdeck-ui-')));
  const root = path.join(base, 'projects');
  fs.cpSync(FIXTURES, root, { recursive: true });
  for (const entry of fs.readdirSync(root, { recursive: true })) {
    if (path.basename(entry) === 'dot-git') fs.renameSync(path.join(root, entry), path.join(root, path.dirname(entry), '.git'));
  }
  for (const repo of fs.readdirSync(root)) {
    const git = path.join(root, repo, '.git');
    if (fs.existsSync(git) && !fs.existsSync(path.join(git, 'HEAD'))) fs.writeFileSync(path.join(git, 'HEAD'), 'ref: refs/heads/main\n');
  }
  const worktrees = closableRepo(path.join(root, 'acme-pay'));
  // Git and du, nothing else: gh and localci stay missing, as the board expects.
  fs.mkdirSync(path.join(base, 'bin'), { recursive: true });
  fs.symlinkSync(GIT, path.join(base, 'bin', 'git'));
  fs.symlinkSync('/usr/bin/du', path.join(base, 'bin', 'du'));
  const desktop = path.join(base, 'desktop');
  const shop = withShop ? shopRepo(root, { bin: path.join(base, 'bin'), base, desktop }) : null;
  const project = withProject ? projectRepos(root, { bin: path.join(base, 'bin'), base, down: Boolean(withProject.down), noRemote: Boolean(withProject.noRemote) }) : null;
  const home = path.join(base, 'home');
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({
    roots: [root], exclude: ['**/.claude/worktrees/**', '**/node_modules/**', '**/.planning/**'],
    projects: { Acme: ['acme-*'], ...(project ? { [STOREFRONT]: ['globex-front', 'globex-back', ...(withProject.noRemote ? ['globex-local'] : [])] } : {}) },
    // Every tick asks the fake gh again, so breaking it shows on the next one.
    ...(shop || project ? { cache: { ghSeconds: 0 } } : {}),
    ...config, appearance: { language: 'es', ...still.appearance, ...config.appearance },
  }));
  const env = { FLIGHTDECK_HOME: home, FLIGHTDECK_DESKTOP_SESSIONS: desktop, PATH: path.join(base, 'bin') };
  for (const s of [...SESSIONS, ...(shop ? SHOP_SESSIONS : []), ...(project ? PROJECT_SESSIONS : [])]) {
    for (const event of s.events) {
      await hook(env, event, {
        session_id: s.id, cwd: path.join(root, s.repo), hook_event_name: event, prompt_id: 'p-1',
        transcript_path: path.join(base, 'transcripts', `${s.id}.jsonl`),
        ...(s.title ? { session_title: s.title } : {}),
        ...(event === 'PermissionRequest' ? { tool_name: 'Bash', tool_input: { command: 'synthetic' } } : {}),
        ...(event === 'Stop' ? { stop_hook_active: false, background_tasks: [], session_crons: [], ...s.stop } : {}),
      });
    }
  }
  if (await main(['reindex'], { env, cwd: root, stdout: quiet, stderr: quiet }) !== 0) throw new Error('reindex failed');
  // The server's only way to open a session. Without it the daemon would run the real /usr/bin/open, so it is always
  // passed: it keeps each call and answers with `opener.code`.
  const opens = [];
  const opener = { code: 0 };
  const openSession = async (command, args) => {
    opens.push([command, args]);
    return { code: opener.code };
  };
  const daemon = createDaemon({ env, notify: async () => {}, openSession, openUrl: async () => {} });
  if (!(await daemon.open()).ok) throw new Error('daemon did not open');
  // The server reads gh's answers from the cache only: a tick puts them there, as the daemon's timer would.
  if (shop || project) await daemon.tick();
  const server = await daemon.serve();
  // What the `ask` hook does: one request that stays open until the question is answered (200) or let go (204).
  // Returns `{ done, abort }`; `done` is `{ status, body }`.
  const ask = (session, questions) => {
    const body = JSON.stringify({ session, questions });
    let request;
    const done = new Promise((resolve, reject) => {
      request = http.request(`${server.url}api/ask`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: server.url.slice(0, -1), 'x-flightdeck-token': server.token },
      }, (res) => {
        let text = '';
        res.on('data', (chunk) => (text += chunk));
        res.on('end', () => resolve({ status: res.statusCode, body: text ? JSON.parse(text) : null }));
      });
      request.on('error', (error) => (error.code === 'ECONNRESET' ? resolve({ status: 0, body: null }) : reject(error)));
      request.end(body);
    });
    return { done, abort: () => request.destroy() };
  };
  return {
    url: server.url,
    ask,
    daemon,
    opens,
    opener,
    shop,
    project,
    hook: (event, body) => hook(env, event, { cwd: root, prompt_id: 'p-2', hook_event_name: event, ...body }),
    home,
    root,
    worktrees,
    env,
    async stop() {
      await daemon.stop();
      fs.rmSync(base, { recursive: true, force: true });
    },
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const board = await startFixtureBoard({ project: process.argv.includes('--project') });
  process.stdout.write(`${board.url}\n`);
  const stop = () => board.stop().then(() => process.exit(0));
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

// ---- a repo sweep's dry run (T-21), as `POST /api/close { repo, dryRun: true }` answers it for acme-pay ----

const MB = 1024 ** 2;
const WT = '/srv/roots/acme-pay-worktrees';
// Eight things stay, one of each reason the dialog words, so that only five show and "y 3 más" follows.
const SWEEP_KEPT = [
  { kind: 'branch', repo: 'acme-pay', name: 'main', reason: 'default-branch' },
  { kind: 'worktree', repo: 'acme-pay', path: `${WT}/tax-lines`, branch: 'feat/tax-lines', reason: 'session-open' },
  { kind: 'worktree', repo: 'acme-pay', path: `${WT}/scratch`, branch: null, reason: 'detached' },
  { kind: 'branch', repo: 'acme-pay', name: 'feat/old-export', reason: 'closed-pr' },
  { kind: 'branch', repo: 'acme-pay', name: 'feat/wip', reason: 'unmerged' },
  { kind: 'remote', repo: 'acme-pay', name: 'origin/main', branch: 'main', reason: 'default-branch' },
  { kind: 'branch', repo: 'acme-pay', name: 'release/acme-q4', reason: 'base-branch' },
  { kind: 'build', repo: 'acme-pay', path: '/srv/roots/acme-pay/dist', worktree: '/srv/roots/acme-pay', reason: 'not-ignored' },
].map((k) => ({ ...k, why: `english words for ${k.reason}` }));

export function sweepPlan({ fingerprint = 'fp-sweep-a', extra = [] } = {}) {
  const items = [
    { kind: 'build', repo: 'acme-pay', path: '/srv/roots/acme-pay/node_modules', worktree: '/srv/roots/acme-pay', bytes: 1024 * MB },
    { kind: 'worktree', repo: 'acme-pay', path: `${WT}/receipt-pdf`, branch: 'feat/receipt-pdf', ignored: [], bytes: 512 * MB },
    { kind: 'branch', repo: 'acme-pay', name: 'feat/receipt-pdf', pr: { number: 11, state: 'MERGED' }, bytes: 0 },
    { kind: 'branch', repo: 'acme-pay', name: 'fix/rounding', pr: null, bytes: 0 },
    ...extra,
    { kind: 'remote', repo: 'acme-pay', name: 'origin/feat/receipt-pdf', branch: 'feat/receipt-pdf', pr: { number: 11, state: 'MERGED' }, bytes: 0 },
  ];
  return { label: 'acme-pay', items, kept: SWEEP_KEPT, bytes: items.reduce((sum, i) => sum + i.bytes, 0), fingerprint };
}

export const emptySweepPlan = () => ({ label: 'acme-pay', items: [], kept: SWEEP_KEPT, bytes: 0, fingerprint: 'fp-sweep-none' });

export const sweepResult = (plan) =>
  ({ dryRun: false, changed: false, result: { items: plan.items.map((i) => ({ ...i, status: 'done' })), freed: plan.bytes } });
