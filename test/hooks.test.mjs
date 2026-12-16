import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { main } from '../src/cli/_main.mjs';
import { hookCommand, nodePath, planInstall, quietTools, recordInstall, writeSettings } from '../src/hooks/install.mjs';
import { asksQuestion } from '../src/hooks/question.mjs';
import { runHook } from '../src/hooks/run.mjs';
import { isShipStep, linkSession } from '../src/index/link.mjs';

const BIN = fileURLToPath(new URL('../bin/deck.mjs', import.meta.url));
const MINUTE = 60 * 1000;
const USER_TEXT = /SYNTHETIC-USER-TEXT|dev@example\.com/;
const temps = [];
after(() => temps.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true })));

function tempDir() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fdeck-hooks-')));
  temps.push(dir);
  return dir;
}

function write(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof content === 'string' ? content : `${JSON.stringify(content, null, 2)}\n`);
}

const payload = (name, over = {}) => ({
  ...JSON.parse(fs.readFileSync(new URL(`./fixtures/hooks/${name}.json`, import.meta.url), 'utf8')),
  ...over,
});

async function hook(home, tool, event, body) {
  await runHook([tool, event], { env: { FLIGHTDECK_HOME: home }, stdin: Readable.from([JSON.stringify(body)]) });
}

const stored = (home, name) => {
  try {
    return JSON.parse(fs.readFileSync(path.join(home, 'sessions', `${name}.json`), 'utf8'));
  } catch {
    return null;
  }
};

const CLAUDE = 'claude-11111111-2222-4333-8444-555555555555';

test('a Claude session walks through its states, and its file keeps no user text', async () => {
  const home = tempDir();
  const seen = [];
  for (const [event, fixture] of [
    ['SessionStart', 'session-start'],
    ['UserPromptSubmit', 'user-prompt-submit'],
    ['PermissionRequest', 'permission-request'],
    ['PostToolUse', 'post-tool-use-wrap-up'],
    ['Stop', 'stop'],
    ['SessionEnd', 'session-end'],
  ]) {
    await hook(home, 'claude', event, payload(fixture));
    const session = stored(home, CLAUDE);
    seen.push([event, session.state, session.reason]);
    assert.doesNotMatch(JSON.stringify(session), USER_TEXT, event);
  }
  assert.deepEqual(seen, [
    ['SessionStart', 'waiting', null],
    ['UserPromptSubmit', 'working', null],
    ['PermissionRequest', 'permission', null],
    ['PostToolUse', 'working', null],
    ['Stop', 'waiting', 'asked'],
    ['SessionEnd', 'ended', null],
  ]);
  assert.equal(stored(home, CLAUDE).toolEvent.name, 'mcp__ccd_turn__wrap_up');
});

test('a turn ends as asked only for a real question to the user', async () => {
  const home = tempDir();
  const turn = async (stop, wrapUp) => {
    await hook(home, 'claude', 'UserPromptSubmit', payload('user-prompt-submit'));
    if (wrapUp) await hook(home, 'claude', 'PostToolUse', payload('post-tool-use-wrap-up', { tool_input: wrapUp }));
    await hook(home, 'claude', 'Stop', payload('stop', stop));
    return stored(home, CLAUDE).reason;
  };
  const running = [{ id: 'b1', type: 'shell', status: 'running' }];

  assert.equal(await turn({}, { ask: 'Apply it?', blocked: true }), 'asked');
  // The flag belongs to its turn: the next prompt clears it.
  assert.equal(await turn({}), null);
  assert.equal(await turn({}, { ask: 'Commit it?' }), null);
  assert.equal(await turn({ last_assistant_message: 'The schema is ready.\n\nShould I apply it?' }), 'asked');
  assert.equal(await turn({ background_tasks: running }), 'idle');
  assert.equal(await turn({ session_crons: [{ id: 'c1' }] }), 'idle');
  assert.equal(await turn({ background_tasks: [{ id: 'b1', status: 'completed' }] }), null);
  // A question wins over a background task.
  assert.equal(await turn({ background_tasks: running, last_assistant_message: 'Which one?' }), 'asked');
});

test('the question rule ignores code, links and earlier paragraphs', () => {
  for (const message of [
    'Should I use tabs or spaces?',
    'Done.\n\nShip it? I will wait here.',
    '¿Lo aplico?',
    '**Which one do you want?**',
    'Can you open https://example.com/page?',
    'これでいいですか？',
    'Is this right?\n\n```\nnpm test\n```',
  ]) {
    assert.equal(asksQuestion(message), true, message);
  }
  for (const message of [
    'Why did it fail? A stale cache.\n\nFixed.',
    'The regex is now `^a?b?$ ?`.',
    'See https://example.com/search?q=1 for the run.',
    'See [the run](https://example.com/?a=1) for details.',
    'Done.\n\n```js\nconst a = b ? c : d\n```',
    'It uses the a ?: b operator.',
    undefined,
  ]) {
    assert.equal(asksQuestion(message), false, String(message));
  }
});

test('a question tool is a question, not an approval, until it is answered', async () => {
  const home = tempDir();
  for (const tool_name of ['AskUserQuestion', 'ExitPlanMode']) {
    await hook(home, 'claude', 'PermissionRequest', payload('permission-request', { tool_name }));
    assert.partialDeepStrictEqual(stored(home, CLAUDE), { state: 'waiting', reason: 'asked', pending: true });
    await hook(home, 'claude', 'PostToolUse', payload('post-tool-use-wrap-up', { tool_name, tool_input: {} }));
    assert.partialDeepStrictEqual(stored(home, CLAUDE), { state: 'working', reason: null, pending: false });
  }
});

test('compaction mid-turn keeps the state, a resumed session waits, and each approval restarts the clock', async () => {
  const home = tempDir();
  await hook(home, 'claude', 'UserPromptSubmit', payload('user-prompt-submit'));
  await hook(home, 'claude', 'SessionStart', payload('session-start', { source: 'compact' }));
  assert.equal(stored(home, CLAUDE).state, 'working');

  await hook(home, 'claude', 'PermissionRequest', payload('permission-request'));
  const first = stored(home, CLAUDE);
  // An older `since` would let the transcript written between the two clear the second approval at once.
  write(path.join(home, 'sessions', `${CLAUDE}.json`), { ...first, since: '2020-01-01T00:00:00.000Z' });
  await hook(home, 'claude', 'PermissionRequest', payload('permission-request'));
  assert.ok(stored(home, CLAUDE).since >= first.since);

  await hook(home, 'claude', 'SessionEnd', payload('session-end'));
  await hook(home, 'claude', 'SessionStart', payload('session-start', { source: 'resume' }));
  assert.equal(stored(home, CLAUDE).state, 'waiting');
});

test('Cursor sessions are keyed by conversation, and its copy of a Claude hook is dropped', async () => {
  const home = tempDir();
  const states = [];
  for (const [event, fixture] of [
    ['beforeSubmitPrompt', 'cursor-before-submit-prompt'],
    ['stop', 'cursor-stop'],
    ['sessionEnd', 'cursor-session-end'],
  ]) {
    await hook(home, 'cursor', event, payload(fixture));
    const session = stored(home, 'cursor-conv-0001');
    states.push(session.state);
    assert.doesNotMatch(JSON.stringify(session), USER_TEXT, event);
  }
  assert.deepEqual(states, ['working', 'waiting', 'ended']);
  assert.equal(stored(home, 'cursor-conv-0001').cwd, '/srv/work/acme-web');

  await hook(home, 'claude', 'Stop', payload('stop', { cursor_version: '3.0.0' }));
  assert.deepEqual(fs.readdirSync(path.join(home, 'sessions')), ['cursor-conv-0001.json']);
});

test('whatever it is given, the hook prints nothing, exits 0 and logs no payload text', () => {
  const home = path.join(tempDir(), 'home');
  const run = (args, input) =>
    spawnSync(process.execPath, [BIN, 'hook', ...args], { input, env: { ...process.env, FLIGHTDECK_HOME: home }, encoding: 'utf8' });
  const cases = [
    [['claude', 'Stop'], '{}'],
    [['claude', 'Stop'], '{"prompt": SYNTHETIC-USER-TEXT'],
    [['claude', 'Stop'], 'null'],
    [['claude', 'Stop'], JSON.stringify({ session_id: '../../escape' })],
    [['claude', 'SYNTHETIC-USER-TEXT'], '{}'],
    [['claude', 'Stop', '--help'], ''],
    [[], ''],
    // The usage hook is a status line: it is no exception either.
    [['claude', 'usage'], '{"model": SYNTHETIC-USER-TEXT'],
    [['claude', 'usage'], 'null'],
  ];
  for (const [args, input] of cases) {
    const result = run(args, input);
    assert.deepEqual([result.status, result.stdout, result.stderr], [0, '', ''], `${args} ${input}`);
  }
  // A status line without limits is normal, not an error: nothing is saved and nothing is logged.
  for (const input of ['{}', '{"rate_limits": null}', '{"rate_limits": {"five_hour": "SYNTHETIC-USER-TEXT"}}']) {
    const result = run(['claude', 'usage'], input);
    assert.deepEqual([result.status, result.stdout, result.stderr], [0, '', ''], input);
  }
  assert.deepEqual(fs.readdirSync(home), ['flightdeck.log']);
  const log = fs.readFileSync(path.join(home, 'flightdeck.log'), 'utf8');
  assert.equal(log.trim().split('\n').length, cases.length);
  assert.doesNotMatch(log, USER_TEXT);

  // Good limits are saved without any of the text around them, and the hook still prints nothing.
  const good = run(['claude', 'usage'], JSON.stringify({ model: { display_name: 'SYNTHETIC-USER-TEXT' }, rate_limits: { five_hour: { used_percentage: 20, resets_at: 4102444800 } } }));
  assert.deepEqual([good.status, good.stdout, good.stderr], [0, '', '']);
  assert.doesNotMatch(fs.readFileSync(path.join(home, 'usage.json'), 'utf8'), USER_TEXT);

  // A data dir that cannot be written is Flightdeck broken: still silent.
  write(path.join(tempDir(), 'file'), 'x');
  const broken = spawnSync(process.execPath, [BIN, 'hook', 'claude', 'Stop'], {
    input: JSON.stringify(payload('stop')), env: { ...process.env, FLIGHTDECK_HOME: path.join(temps.at(-1), 'file') }, encoding: 'utf8',
  });
  assert.deepEqual([broken.status, broken.stdout, broken.stderr], [0, '', '']);
  const brokenUsage = spawnSync(process.execPath, [BIN, 'hook', 'claude', 'usage'], {
    input: JSON.stringify({ rate_limits: { five_hour: { used_percentage: 20, resets_at: 4102444800 } } }),
    env: { ...process.env, FLIGHTDECK_HOME: path.join(temps.at(-1), 'file') },
    encoding: 'utf8',
  });
  assert.deepEqual([brokenUsage.status, brokenUsage.stdout, brokenUsage.stderr], [0, '', '']);

  // So is an install whose node or script is gone: the installed command itself stays silent.
  const command = hookCommand('claude', 'Stop', { node: "/nowhere/it's node", script: '/nowhere/bin/deck.mjs' });
  const gone = spawnSync('/bin/sh', ['-c', command], { input: '{}', encoding: 'utf8' });
  assert.deepEqual([gone.status, gone.stdout, gone.stderr], [0, '', '']);
});

// ---- fdeck install ----

const OWN = {
  claude: {
    permissions: { allow: ['Bash(ls:*)'] },
    hooks: {
      PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'guard.sh' }] }],
      PostToolUse: [{ matcher: '*', hooks: [{ type: 'command', command: 'budget.py' }] }],
      Stop: [{ hooks: [{ type: 'command', command: 'echo fdeck hook claude Stop' }] }],
    },
    model: 'some-model',
  },
  cursor: { version: 1, hooks: { stop: [{ command: './mine.sh' }] } },
};

function toolFiles() {
  const dir = tempDir();
  const files = { claude: path.join(dir, 'claude', 'settings.json'), cursor: path.join(dir, 'cursor', 'hooks.json') };
  write(files.claude, OWN.claude);
  const env = {
    FLIGHTDECK_HOME: path.join(dir, 'home'),
    FLIGHTDECK_CLAUDE_SETTINGS: files.claude,
    FLIGHTDECK_CURSOR_HOOKS: files.cursor,
    FLIGHTDECK_APPLICATIONS: path.join(dir, 'Applications'),
  };
  const read = (tool) => fs.readFileSync(files[tool], 'utf8');
  return { dir, files, env, read };
}

async function fdeck(env, cwd, ...argv) {
  let out = '';
  let err = '';
  const code = await main(argv, {
    env: { FLIGHTDECK_DESKTOP_SESSIONS: path.join(env.FLIGHTDECK_HOME, 'no-desktop'), ...env },
    cwd,
    stdout: { write: (text) => (out += text) },
    stderr: { write: (text) => (err += text) },
  });
  return { code, lines: out.split('\n').filter(Boolean), err };
}

test('install only adds, changes nothing the second time, and --remove gives the file back byte for byte', async () => {
  const t = toolFiles();
  write(t.files.cursor, OWN.cursor);
  const original = { claude: t.read('claude'), cursor: t.read('cursor') };

  const dry = await fdeck(t.env, t.dir, 'install', '--dry-run');
  assert.equal(dry.code, 0);
  assert.deepEqual(dry.lines.filter((line) => line.startsWith('-')), []);
  assert.ok(dry.lines.some((line) => line.startsWith('+') && line.includes('hook cursor beforeSubmitPrompt')));
  assert.deepEqual({ claude: t.read('claude'), cursor: t.read('cursor') }, original);
  assert.equal(fs.existsSync(t.env.FLIGHTDECK_HOME), false);

  await fdeck(t.env, t.dir, 'install');
  const claude = JSON.parse(t.read('claude'));
  assert.deepEqual(claude.hooks.PreToolUse, OWN.claude.hooks.PreToolUse);
  assert.deepEqual(claude.hooks.PostToolUse[0], OWN.claude.hooks.PostToolUse[0]);
  assert.deepEqual(claude.hooks.Stop[0], OWN.claude.hooks.Stop[0]);
  assert.equal(claude.hooks.PostToolUse[1].matcher, 'mcp__ccd_turn__wrap_up|AskUserQuestion|ExitPlanMode');
  // The one tool hook is the only one: nothing else may run per tool call.
  assert.deepEqual(Object.keys(claude.hooks).sort(), [
    'PermissionRequest', 'PostToolUse', 'PreToolUse', 'SessionEnd', 'SessionStart', 'Stop', 'StopFailure', 'UserPromptSubmit',
  ]);
  assert.deepEqual(JSON.parse(t.read('cursor')).hooks.stop[0], OWN.cursor.hooks.stop[0]);

  const installed = { claude: t.read('claude'), cursor: t.read('cursor') };
  await fdeck(t.env, t.dir, 'install');
  assert.deepEqual({ claude: t.read('claude'), cursor: t.read('cursor') }, installed);
  assert.equal(fs.readFileSync(`${t.files.claude}.flightdeck-bak`, 'utf8'), original.claude);

  await fdeck(t.env, t.dir, 'install', '--remove');
  assert.deepEqual({ claude: t.read('claude'), cursor: t.read('cursor') }, original);
});

const ASK_GROUP = (paths) => ({
  matcher: 'AskUserQuestion',
  hooks: [{ type: 'command', command: `'${paths.node}' '${paths.script}' hook claude ask 2>/dev/null || true`, timeout: 86400 }],
});

test('the ask hook is its own group in PermissionRequest, from nothing and from an install without it', async () => {
  const t = toolFiles();
  const paths = { node: '/opt/node/bin/node', script: '/opt/fdeck/bin/deck.mjs' };
  const apply = () => planInstall(t.env, { paths }).filter((plan) => plan.changed).map(writeSettings);

  // What the previous release wrote: one status group, and a group of someone else's around it.
  const before = structuredClone(OWN.claude);
  before.hooks.PermissionRequest = [
    { hooks: [{ type: 'command', command: 'theirs-first.sh' }] },
    { hooks: [{ type: 'command', command: hookCommand('claude', 'PermissionRequest', paths), timeout: 5 }] },
    { matcher: 'Bash', hooks: [{ type: 'command', command: 'theirs-last.sh' }] },
  ];
  write(t.files.claude, before);
  apply();
  const upgraded = JSON.parse(t.read('claude'));
  assert.deepEqual(upgraded.hooks.PermissionRequest.slice(0, 3), before.hooks.PermissionRequest);
  assert.deepEqual(upgraded.hooks.PermissionRequest[3], ASK_GROUP(paths));
  assert.equal(upgraded.hooks.PermissionRequest.length, 4);
  assert.deepEqual(upgraded.hooks.PreToolUse, before.hooks.PreToolUse);
  assert.deepEqual(upgraded.hooks.Stop[0], before.hooks.Stop[0]);

  const settled = t.read('claude');
  assert.deepEqual(apply(), [], 'a second run writes nothing');
  assert.equal(t.read('claude'), settled);

  // Taking ours out leaves the other groups of the same event exactly where they were.
  await fdeck(t.env, t.dir, 'install', '--remove');
  assert.deepEqual(JSON.parse(t.read('claude')).hooks.PermissionRequest, [before.hooks.PermissionRequest[0], before.hooks.PermissionRequest[2]]);

  // From nothing: the same two groups of ours, and nothing else is added.
  const fresh = toolFiles();
  write(fresh.files.claude, {});
  planInstall(fresh.env, { paths }).forEach(writeSettings);
  const groups = JSON.parse(fresh.read('claude')).hooks.PermissionRequest;
  assert.deepEqual(groups.map((group) => group.matcher), [undefined, 'AskUserQuestion']);
  assert.deepEqual(groups[1], ASK_GROUP(paths));
  assert.match(groups[0].hooks[0].command, /hook claude PermissionRequest >\/dev\/null 2>&1 \|\| true$/);
});

test('the ask hook follows a new node path, is taken out by --remove, and a dry run writes nothing', async () => {
  const t = toolFiles();
  const original = t.read('claude');
  const dry = await fdeck(t.env, t.dir, 'install', '--dry-run');
  assert.ok(dry.lines.some((line) => line.startsWith('+') && line.includes('hook claude ask')));
  assert.equal(t.read('claude'), original);

  const apply = (paths) => planInstall(t.env, { paths }).filter((plan) => plan.changed).forEach(writeSettings);
  apply({ node: '/old/node', script: '/opt/fdeck/bin/deck.mjs' });
  apply({ node: '/new/node', script: '/opt/fdeck/bin/deck.mjs' });
  const after = t.read('claude');
  assert.doesNotMatch(after, /\/old\/node/);
  assert.equal(after.match(/hook claude ask /g).length, 1);

  await fdeck(t.env, t.dir, 'install', '--remove');
  assert.equal(t.read('claude'), original);
});

test('--remove deletes only a file the install created, and only while nothing else is in it', async () => {
  const t = toolFiles();
  await fdeck(t.env, t.dir, 'install');
  await fdeck(t.env, t.dir, 'install', '--remove');
  assert.equal(fs.existsSync(t.files.cursor), false);

  await fdeck(t.env, t.dir, 'install');
  const mine = JSON.parse(t.read('cursor'));
  mine.hooks.stop.push(OWN.cursor.hooks.stop[0]);
  write(t.files.cursor, mine);
  await fdeck(t.env, t.dir, 'install', '--remove');
  assert.deepEqual(JSON.parse(t.read('cursor')), OWN.cursor);
});

test('a new node path replaces our entries, even one the user moved into their own group', () => {
  const t = toolFiles();
  const apply = (paths) => planInstall(t.env, { paths }).filter((plan) => plan.changed).forEach(writeSettings);
  apply({ node: '/old/node', script: '/opt/fdeck/bin/deck.mjs' });
  const settings = JSON.parse(t.read('claude'));
  settings.hooks.Stop = [{ hooks: [...settings.hooks.Stop[0].hooks, ...settings.hooks.Stop[1].hooks] }];
  write(t.files.claude, settings);

  apply({ node: '/new/node', script: '/opt/fdeck/bin/deck.mjs' });
  const after = t.read('claude');
  assert.doesNotMatch(after, /\/old\/node/);
  assert.deepEqual(JSON.parse(after).hooks.Stop.map((group) => group.hooks.length), [1, 1]);
  assert.deepEqual(JSON.parse(after).hooks.Stop[0], OWN.claude.hooks.Stop[0]);
  assert.equal(after.match(/hook claude Stop >/g).length, 1);
});

test('a settings file that cannot be read safely stops the install before either file changes', async () => {
  const t = toolFiles();
  write(t.files.cursor, '{ "version": 1, // mine\n}');
  const before = t.read('claude');
  const run = await fdeck(t.env, t.dir, 'install');
  assert.equal(run.code, 1);
  assert.match(run.err, /not valid JSON, left untouched/);
  assert.equal(t.read('claude'), before);
});

test('a linked settings file stays a link, with its permissions', () => {
  const t = toolFiles();
  const target = path.join(t.dir, 'dotfiles', 'settings.json');
  fs.mkdirSync(path.dirname(target));
  fs.renameSync(t.files.claude, target);
  fs.chmodSync(target, 0o640);
  fs.symlinkSync(target, t.files.claude);
  planInstall(t.env).forEach(writeSettings);
  assert.ok(fs.lstatSync(t.files.claude).isSymbolicLink());
  assert.match(fs.readFileSync(target, 'utf8'), /hook claude Stop/);
  assert.equal(fs.statSync(target).mode & 0o777, 0o640);
});

test('the node path prefers a link that outlives an upgrade, only when it is the same node', () => {
  const dir = tempDir();
  const [real, other, link] = ['node-26.1', 'node-24', 'node'].map((name) => path.join(dir, name));
  write(real, '');
  write(other, '');
  fs.symlinkSync(real, link);
  assert.equal(nodePath(real, [link]), link);
  assert.equal(nodePath(other, [link]), other);
});

test('a tool that stays quiet 10 minutes after the install is reported', async () => {
  const home = tempDir();
  const installed = Date.now() - 11 * MINUTE;
  const plans = [{ tool: 'claude', changed: true }, { tool: 'cursor', changed: true }];
  recordInstall(home, plans, { remove: false, now: installed });
  assert.deepEqual(quietTools(home, installed + 9 * MINUTE), []);
  await hook(home, 'claude', 'Stop', payload('stop'));
  // Reinstalling without a change must not restart the clock.
  recordInstall(home, plans.map((plan) => ({ ...plan, changed: false })), { remove: false, now: Date.now() });
  assert.deepEqual(quietTools(home, Date.now()).map((q) => q.tool), ['cursor']);
});

// ---- sessions and their tasks ----

const roadmap = (rows) => `# Checkout\n\n## Phases and tasks\n| Task | Repo | Depends on | Status | PR | Note |\n|---|---|---|---|---|---|\n${rows.join('\n')}\n`;
const row = (id, status, pr = '') => `| [${id}](tasks/${id}.md) Work | acme-api | — | ${status} | ${pr} | |`;
const taskFile = (id, branch) => `# ${id}: Work\n\n- **Branch:** ${branch}\n\n## Goal\nWork.\n`;

// Two repos with real git files: `acme-api` (a main checkout on main, and a worktree the app named itself) and
// `acme-web`, which no roadmap covers.
async function board({ rows = [] } = {}) {
  const base = tempDir();
  const root = path.join(base, 'projects');
  const api = path.join(root, 'acme-api');
  const web = path.join(root, 'acme-web');
  for (const [repo, name] of [[api, 'acme-api'], [web, 'acme-web']]) {
    write(path.join(repo, '.git', 'config'), `[remote "origin"]\n\turl = git@git.example.com:acme/${name}.git\n`);
    write(path.join(repo, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  }
  const worktree = (name, branch) => {
    const dir = path.join(api, '.claude', 'worktrees', name);
    const gitDir = path.join(api, '.git', 'worktrees', name);
    write(path.join(dir, '.git'), `gitdir: ${gitDir}\n`);
    write(path.join(gitDir, 'commondir'), '../..\n');
    write(path.join(gitDir, 'HEAD'), `ref: refs/heads/${branch}\n`);
    return dir;
  };
  const plan = path.join(api, 'docs', 'features', 'checkout');
  write(path.join(plan, 'ROADMAP.md'), roadmap([
    row('T-01', 'todo'), row('T-02', 'in progress'), row('T-03', 'todo', '[#7](https://git.example.com/acme/acme-api/pull/7)'),
    ...rows,
  ]));
  for (const [id, branch] of [['T-01', 'feat/one'], ['T-02', 'feat/two'], ['T-03', 'feat/three']]) {
    write(path.join(plan, 'tasks', `${id}.md`), taskFile(id, branch));
  }
  const home = path.join(base, 'home');
  const desktop = path.join(base, 'desktop');
  const env = { FLIGHTDECK_HOME: home, FLIGHTDECK_DESKTOP_SESSIONS: desktop };
  assert.equal((await fdeck(env, root, 'reindex', '--root', root)).code, 0);

  const ago = (minutes) => new Date(Date.now() - minutes * MINUTE).toISOString();
  const session = (id, over) => write(path.join(home, 'sessions', `claude-${id}.json`), {
    tool: 'claude', sessionId: id, state: 'working', reason: null, pending: false, askedFlag: false,
    since: ago(1), lastEvent: ago(1), cwd: web, title: null, transcriptPath: null, ...over,
  });
  const record = (id, over) => write(path.join(desktop, 'account', 'org', `local_${id}.json`), {
    cliSessionId: id, isArchived: false, ...over,
  });
  const transcript = (id, minutesAgo) => {
    const file = path.join(base, 'transcripts', `${id}.jsonl`);
    write(file, '');
    const at = new Date(Date.now() - minutesAgo * MINUTE);
    fs.utimesSync(file, at, at);
    return file;
  };
  const list = async (...argv) => {
    const run = await fdeck(env, root, 'sessions', '--json', ...argv);
    return Object.fromEntries(run.lines.map((line) => JSON.parse(line)).map((s) => [s.sessionId, s]));
  };
  return { base, root, api, web, env, desktop, worktree, session, record, transcript, ago, list };
}

test('links a session by title, then branch, then the main checkout, else leaves it loose', async () => {
  const b = await board({ rows: [row('AB-12', 'todo')] });
  const wt = b.worktree('pay-1a2b', 'claude/pay-1a2b');
  // Title beats a branch that says otherwise.
  b.session('title', { cwd: b.worktree('by-title', 'feat/two'), title: 'T-01 Work' });
  // The desktop record's title wins over the hook's, which a first prompt may not carry.
  b.session('desktop', { cwd: wt });
  b.record('desktop', { title: 'T-03 Work' });
  const inside = path.join(b.worktree('by-branch', 'feat/three'), 'docs');
  fs.mkdirSync(inside);
  b.session('branch', { cwd: inside });
  // The app names its own worktree branches: with no title there is nothing to go on.
  b.session('worktree', { cwd: wt });
  b.session('checkout', { cwd: b.api });
  // A removed worktree still sits inside the main checkout's folder, but is not it.
  b.session('removed', { cwd: path.join(b.api, '.claude', 'worktrees', 'gone') });
  b.session('elsewhere', { cwd: b.web, title: 'T-01 Work' });
  // An id with its own prefix links only when a row has it.
  b.session('prefixed', { cwd: wt, title: 'AB-12 Work' });
  b.session('norow', { cwd: wt, title: 'AB-13 Work' });

  const sessions = await b.list();
  const links = Object.fromEntries(Object.entries(sessions).map(([id, s]) => [id, [s.task, s.link, s.probably]]));
  assert.deepEqual(links, {
    title: ['T-01', 'title', false],
    desktop: ['T-03', 'title', false],
    branch: ['T-03', 'branch', false],
    worktree: [null, null, false],
    checkout: ['T-02', 'checkout', true],
    removed: [null, null, false],
    elsewhere: [null, null, false],
    prefixed: ['AB-12', 'title', false],
    norow: [null, null, false],
  });
  assert.equal(sessions.elsewhere.project, 'acme-web');
});

test('a repeated task id or branch links nothing, and an open pull request that names the task does', () => {
  const task = (tid, branch) => ({ tid, status: 'in progress', prs: [], detail: { branch } });
  const live = (...tasks) => ({ identity: 'repo', error: null, state: 'in flight', tasks });
  const twice = [live(task('T-01', 'feat/a')), live(task('T-01', 'feat/a'))];
  const session = { identity: 'repo', title: 'T-01 Work', branch: 'feat/a', mainCheckout: true };
  assert.equal(linkSession(session, twice), null);

  const one = [live(task('T-04', 'feat/planned'))];
  const worker = { identity: 'repo', title: null, branch: 'claude/other', mainCheckout: false };
  const pulls = [{ headRefName: 'claude/other', title: 'Retries', body: 'Implements T-04.' }];
  assert.equal(linkSession(worker, one, { pulls }).via, 'pr');
  assert.equal(linkSession(worker, [{ ...one[0], state: 'done' }], { pulls }), null);

  const lettered = [live(task('M-02a', 'feat/planned'))];
  const naming = (id) => [{ headRefName: 'claude/other', title: 'Retries', body: `Implements ${id}.` }];
  assert.equal(linkSession(worker, lettered, { pulls: naming('M-02a') }).task.tid, 'M-02a');
  assert.equal(linkSession(worker, lettered, { pulls: naming('M-02b') }), null);
  assert.equal(linkSession(worker, lettered, { pulls: naming('M-02') }), null);

  assert.equal(isShipStep('dispatch acme p1b: T-01, T-02'), true);
});

test('silent, cleared approvals and the reason of a finished turn are worked out when read', async () => {
  const b = await board();
  const pending = { since: b.ago(10), lastEvent: b.ago(10), pending: true };
  // The transcript moved well after the request: it was approved.
  b.session('approved', { ...pending, state: 'permission', transcriptPath: b.transcript('approved', 2) });
  b.session('blocked', { ...pending, state: 'permission', transcriptPath: b.transcript('blocked', 10) });
  b.session('answered', { ...pending, state: 'waiting', reason: 'asked', transcriptPath: b.transcript('answered', 2) });
  // A finished turn's question stays: the transcript gets bookkeeping entries after Stop.
  b.session('asked', { state: 'waiting', reason: 'asked', since: b.ago(10), transcriptPath: b.transcript('asked', 2) });
  b.session('dead', { since: b.ago(40), lastEvent: b.ago(40), transcriptPath: b.transcript('dead', 25) });
  b.session('busy', { since: b.ago(40), lastEvent: b.ago(40), transcriptPath: b.transcript('busy', 3) });
  b.session('flagged', { state: 'waiting' });
  b.record('flagged', { turnWrapUp: { needsUser: 'Apply it?' } });
  b.session('archived', { state: 'waiting' });
  b.record('archived', { isArchived: true });
  b.session('ready', { state: 'waiting', cwd: b.api, title: 'T-03 Work' });
  b.session('ship', { state: 'waiting', title: 'Integrate checkout p1: T-01' });
  b.session('plain', { state: 'waiting', cwd: b.api, title: 'T-01 Work' });
  // It will wake by itself, so an open pull request does not make it ready.
  b.session('asleep', { state: 'waiting', reason: 'idle', cwd: b.api, title: 'T-03 Work' });
  b.session('closed', { state: 'ended' });

  const states = async (...argv) =>
    Object.fromEntries(Object.values(await b.list(...argv)).map((s) => [s.sessionId, s.reason ? `${s.state}:${s.reason}` : s.state]));
  assert.deepEqual(await states(), {
    approved: 'working', blocked: 'permission', answered: 'working', asked: 'waiting:asked', dead: 'silent',
    busy: 'working', flagged: 'waiting:asked', ready: 'waiting:done', ship: 'waiting:done', plain: 'waiting:idle',
    asleep: 'waiting:idle',
  });
  assert.equal((await states('--all')).closed, 'ended');
  // A record that changes is read again; one that stops making sense reads as unknown.
  b.record('flagged', {});
  const file = path.join(b.desktop, 'account', 'org', 'local_flagged.json');
  const later = new Date(Date.now() + MINUTE);
  fs.utimesSync(file, later, later);
  assert.equal((await states()).flagged, 'waiting:idle');
});

test('show gives a task its session, and sessions lists what needs you first', async () => {
  const b = await board();
  b.session('worker', { cwd: b.api, title: 'T-01 Work', since: b.ago(3) });
  b.session('stuck', { state: 'permission' });

  const text = await fdeck(b.env, b.root, 'show', 'T-01');
  assert.ok(text.lines.some((line) => /^session: working +3m +claude +T-01 Work$/.test(line)), text.lines.join('\n'));
  const json = await fdeck(b.env, b.root, 'show', 'T-01', '--json');
  assert.partialDeepStrictEqual(JSON.parse(json.lines[0]), { sessions: [{ sessionId: 'worker', task: 'T-01' }] });

  const list = await fdeck(b.env, b.root, 'sessions');
  assert.match(list.lines[0], /^permission .*loose, project acme-web/);
  assert.match(list.lines[1], /^working .*acme-api@main +acme-api\/checkout:T-01 +T-01 Work$/);

  fs.rmSync(path.join(b.env.FLIGHTDECK_HOME, 'sessions'), { recursive: true });
  assert.equal((await fdeck(b.env, b.root, 'sessions')).code, 3);
});

test('folders a desktop session added suggest a project, only between different indexed repos', async () => {
  const b = await board();
  const added = (...directories) => ({ type: 'addDirectories', destination: 'session', directories });
  const notes = path.join(b.base, 'notes');
  fs.mkdirSync(notes);
  b.record('one', {
    originCwd: b.worktree('app-1', 'claude/app-1'),
    sessionPermissionUpdates: [added(notes, b.api, path.join(b.api, 'docs'))],
  });
  const reindex = async () => JSON.parse((await fdeck(b.env, b.root, 'reindex', '--root', b.root, '--json')).lines[0]).suggestions;
  const desktop = (list) => list.filter((s) => s.source === 'desktop');
  assert.deepEqual(desktop(await reindex()), []);

  b.record('two', { originCwd: b.web, sessionPermissionUpdates: [added(b.api)] });
  assert.deepEqual(desktop(await reindex()), [{ source: 'desktop', repos: ['acme-api', 'acme-web'], added: 'acme-api' }]);
});
