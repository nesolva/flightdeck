// A served board over synthetic fixtures, for the UI smoke test (test/ui.spec.mjs) and for looking at the app by
// hand: `node test/ui/fixtures.mjs` prints the URL and serves until Ctrl-C. Nothing here comes from a real machine.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { main } from '../../src/cli/_main.mjs';
import { createDaemon } from '../../src/daemon/daemon.mjs';
import { runHook } from '../../src/hooks/run.mjs';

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
  const write = (file, text) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  };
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

async function hook(env, event, body) {
  await runHook(['claude', event], { env, stdin: Readable.from([JSON.stringify(body)]) });
}

// `config`: keys added to the fixture's config.json. FLIGHTDECK_TEST_STILL=1 turns both animated-glass switches off,
// so the T-07 smoke can run against the static glass too.
export async function startFixtureBoard({ config = {} } = {}) {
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
  const home = path.join(base, 'home');
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({
    roots: [root], exclude: ['**/.claude/worktrees/**', '**/node_modules/**', '**/.planning/**'],
    projects: { Acme: ['acme-*'] },
    ...still,
    ...config,
  }));
  const env = { FLIGHTDECK_HOME: home, FLIGHTDECK_DESKTOP_SESSIONS: path.join(base, 'desktop'), PATH: path.join(base, 'bin') };
  for (const s of SESSIONS) {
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
  const daemon = createDaemon({ env, notify: async () => {} });
  if (!(await daemon.open()).ok) throw new Error('daemon did not open');
  const server = await daemon.serve();
  return {
    url: server.url,
    daemon,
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
  const board = await startFixtureBoard();
  process.stdout.write(`${board.url}\n`);
  const stop = () => board.stop().then(() => process.exit(0));
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}
