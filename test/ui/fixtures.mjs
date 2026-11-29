// A served board over synthetic fixtures, for the UI smoke test (test/ui.spec.mjs) and for looking at the app by
// hand: `node test/ui/fixtures.mjs` prints the URL and serves until Ctrl-C. Nothing here comes from a real machine.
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

async function hook(env, event, body) {
  await runHook(['claude', event], { env, stdin: Readable.from([JSON.stringify(body)]) });
}

export async function startFixtureBoard() {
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
  const home = path.join(base, 'home');
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({
    roots: [root], exclude: ['**/.claude/worktrees/**', '**/node_modules/**', '**/.planning/**'],
    projects: { Acme: ['acme-*'] },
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
