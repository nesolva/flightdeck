// Runs the tasks of the own roadmaps whose autopilot the user turned on, one at a time per roadmap, each in a new
// `claude -p` session. What it may do is what the user's settings say, never everything; a git repo's work goes to a
// worktree and a branch of its own. A task that needs the user, or a run that leaves its task open, holds the roadmap
// until the user answers. The log gets ids and codes, never a title.
//
// A run outlives the daemon: it is its own process group, its output goes to a file, and the next daemon finds it by its
// pid and its session id. No pid is trusted, and none is stopped, unless its command line still carries that id.
//
// Another daemon, a command of the user's or a crash may come between any two steps here: docs/models/autopilot has the
// model these rules were checked with. Change the rules there first.
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { firstLine, run } from '../collect/run.mjs';
import { nodePath, scriptPath } from '../hooks/install.mjs';
import { transaction } from '../index/db.mjs';
import { listDrops } from '../index/drops.mjs';
import { wordsFor } from '../index/language.mjs';
import { holder } from '../index/holder.mjs';
import { blockTask, claimNext, pickNext, planPath, readPlan } from '../index/plans.mjs';
import { system32 } from '../platform/open.mjs';

const KILL_AFTER_MS = 15_000;
const KEPT_MS = 30 * 24 * 60 * 60 * 1000;
const OUTPUT_BYTES = 8 * 1024 * 1024;
const MAX_ERROR = 200;

// What a run may always do: keep its task up to date, and commit in its own branch.
export const OWN_TOOLS = [
  'Bash(fdeck task *)', 'Bash(fdeck plan next *)', 'Bash(fdeck plan log *)', 'Bash(fdeck show *)', 'Bash(fdeck result *)',
  'Bash(git status *)', 'Bash(git diff *)', 'Bash(git log *)', 'Bash(git add *)', 'Bash(git commit *)',
];

// Set for every run, so that a run cannot turn autopilot on or widen it (`fdeck plan autopilot`, `fdeck config`).
export const RUN_FLAG = 'FLIGHTDECK_AUTOPILOT';

// The whole prompt: fixed words around a ref. The task's own text is read by the agent through fdeck.
export const runPrompt = (ref, { git }) => [
  `You are running unattended, started by Flightdeck's autopilot, on one task: ${ref}.`,
  `1. Run \`fdeck task start ${ref}\`: it prints the task, its criteria, and any answer the user gave.`,
  `2. Do that task and nothing else. At each real step run \`fdeck task note ${ref} "<one short line>"\`, and tick each criterion you meet with \`fdeck task check ${ref} <n>\`.`,
  `   When the work can be seen or heard (an image, a render, a model, a video, a page), show it as it goes with \`fdeck result add ${ref} <file>\`.`,
  git ? '3. Commit your work on the current branch, which is this roadmap\'s own. Do not push, merge or open a pull request unless the task says so.'
    : '3. This folder is not a git repo: change only what the task needs.',
  `4. End with exactly one of these: \`fdeck task done ${ref} "<what you did and how you checked it>"\`; \`fdeck task ask ${ref} "<question>"\` when only the user can decide (never with --wait); \`fdeck task block ${ref} "<reason>"\` when something else stops you, such as a command you have no permission for: name it.`,
  'Never report as done what you did not check. Nobody reads your final message: what matters has to be on the task.',
].join('\n');

function findIn(dirs, name) {
  return dirs.filter(Boolean).map((dir) => path.join(dir, name)).find((file) => {
    try {
      fs.accessSync(file, fs.constants.X_OK);
      return fs.statSync(file).isFile();
    } catch {
      return false;
    }
  }) ?? null;
}

// Claude Code's executable. A service starts with a short PATH, so the usual places are looked at too. On Windows only an
// .exe: a .cmd runs in a shell, which nothing here does.
export function findClaude(env, platform = process.platform) {
  const home = env.HOME || env.USERPROFILE || os.homedir();
  const listed = (env.PATH ?? env.Path ?? '').split(path.delimiter);
  const usual = [path.join(home, '.local', 'bin'), path.join(home, '.claude', 'local'), '/opt/homebrew/bin', '/usr/local/bin'];
  return findIn([...listed, ...usual], platform === 'win32' ? 'claude.exe' : 'claude');
}

const quoted = (value) => `'${value.replaceAll("'", `'\\''`)}'`;

// `fdeck` for the runs, whatever way Flightdeck was installed. Returns the folder to put first in the PATH.
export function writeShim(home, { node = nodePath(), script = scriptPath(), platform = process.platform } = {}) {
  const dir = path.join(home, 'bin');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(dir, 'fdeck'), `#!/bin/sh\nexec ${quoted(node)} ${quoted(script)} "$@"\n`, { mode: 0o700 });
  if (platform === 'win32') fs.writeFileSync(path.join(dir, 'fdeck.cmd'), `@"${node}" "${script}" %*\r\n`);
  return dir;
}

// The run's environment: the user's, without what says it is inside another agent's session.
export function runEnv(env, shimDir) {
  const drop = /^(CLAUDECODE|CLAUDE_CODE_(SESSION_ID|ENTRYPOINT|SSE_PORT|CHILD_SESSION|TASK_LIST_ID)|CODEX_THREAD_ID|CODEX_SANDBOX.*)$/;
  const kept = Object.fromEntries(Object.entries(env).filter(([name]) => !drop.test(name)));
  const name = Object.keys(kept).find((each) => each.toUpperCase() === 'PATH') ?? 'PATH';
  return { ...kept, [name]: [shimDir, kept[name]].filter(Boolean).join(path.delimiter), [RUN_FLAG]: '1' };
}

export function runArgs({ ref, sessionId, git, settings }) {
  return [
    '-p', runPrompt(ref, { git }), '--session-id', sessionId, '--output-format', 'json', '--permission-mode', settings.permissionMode,
    `--name=${ref}`,
    ...(settings.model ? [`--model=${settings.model}`] : []),
    ...(settings.maxBudgetUsd ? ['--max-budget-usd', String(settings.maxBudgetUsd)] : []),
    // Last: it takes every word that follows.
    '--allowedTools', ...OWN_TOOLS, ...settings.allowedTools,
  ];
}

// A command line that carries the session id is that run, whatever else its pid may have been given to since.
async function commandLine(pid, platform, env) {
  if (platform === 'linux') {
    try {
      return fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8');
    } catch {
      return '';
    }
  }
  if (platform === 'win32') {
    const shell = path.join(system32(env), 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    return (await run(shell, ['-NoProfile', '-NonInteractive', '-Command', `(Get-CimInstance Win32_Process -Filter 'ProcessId=${Number(pid)}').CommandLine`], { env })).stdout;
  }
  return (await run('ps', ['-ww', '-o', 'args=', '-p', String(pid)], { env })).stdout;
}

// The pid of a run that was started and whose pid was not kept, or null. Its session id is in no other command line.
async function pidOf(sessionId, platform, env) {
  const { stdout } = platform === 'win32'
    ? await run(path.join(system32(env), 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoProfile', '-NonInteractive', '-Command',
      'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.CommandLine -replace \'\\s+\', \' \')" }'], { env })
    : await run('ps', ['-axww', '-o', 'pid=,args='], { env });
  const line = stdout.split('\n').find((each) => each.includes(sessionId));
  return Number(/^\s*(\d+)/.exec(line ?? '')?.[1]) || null;
}

// The run and everything it started.
async function stopTree(pid, signal, platform, env) {
  // `kill(-null)` is `kill(0)`: this process's own group.
  if (!(pid > 0)) return;
  if (platform === 'win32') {
    await run(path.join(system32(env), 'taskkill.exe'), ['/PID', String(pid), '/T', '/F'], { env });
    return;
  }
  try {
    process.kill(-pid, signal);
  } catch {
    // Already gone.
  }
}

const deniedName = (each) => {
  const words = String(each?.tool_input?.command ?? '').trim().split(/\s+/).slice(0, 2).filter((word) => /^[\w./-]{1,40}$/.test(word));
  return words.length ? `${each.tool_name}(${words.join(' ')})` : String(each?.tool_name ?? '').slice(0, 60);
};

// What a run left: { failed, error, cost, turns, denied }. An output cut short or in another shape is a failed run.
export function readOutcome(base) {
  const read = (file) => {
    try {
      return fs.statSync(file).size <= OUTPUT_BYTES ? fs.readFileSync(file, 'utf8') : '';
    } catch {
      return '';
    }
  };
  const short = (value) => firstLine(value).slice(0, MAX_ERROR) || null;
  let value = null;
  try {
    const parsed = JSON.parse(read(`${base}.json`));
    value = Array.isArray(parsed) ? parsed.findLast((each) => each?.type === 'result') : parsed;
  } catch {
    // Said below.
  }
  if (!value || typeof value !== 'object') {
    return { failed: true, error: short(read(`${base}.err`)) ?? 'ended with no result', cost: null, turns: null, denied: [] };
  }
  const failed = value.is_error === true;
  return {
    failed,
    error: failed ? short(typeof value.result === 'string' && value.result ? value.result : String(value.subtype ?? 'error')) : null,
    cost: Number.isFinite(value.total_cost_usd) ? value.total_cost_usd : null,
    turns: Number.isInteger(value.num_turns) ? value.num_turns : null,
    denied: [...new Set((Array.isArray(value.permission_denials) ? value.permission_denials : []).map(deniedName).filter(Boolean))].slice(0, 5),
  };
}

// What the task asks the user when a run left it open. The app and the board show it as it is.
function leftOpen(run, { failed, error, denied }, tr) {
  if (run.error === 'stopped') return tr('Paraste esta corrida de autopilot. Respondé qué hacer distinto para que siga, o tomala vos.');
  if (run.error === 'timeout') return tr('Autopilot paró la corrida porque pasó el tiempo máximo. Mirá lo que dejó en la rama y decí cómo seguir.');
  if (failed) return tr`La corrida de autopilot terminó con un error: ${error}. Respondé para que vuelva a probar.`;
  if (denied.length) return tr`Autopilot no tuvo permiso para: ${denied.join(', ')}. Permitilo en Ajustes → Autopilot y respondé para que siga.`;
  return tr('La corrida de autopilot terminó sin cerrar la tarea. Mirá lo que dejó y decí cómo seguir.');
}

// `changed()`: told after anything moved. `launch`, `find`, `lineOf`, `findRun` and `stopRun` are the outside world, for tests.
export function createAutopilot({
  db, config, home, env, now = Date.now, log = () => {}, changed = () => {}, platform = process.platform,
  launch = spawn, find = findClaude, lineOf = commandLine, findRun = pidOf, stopRun = stopTree,
}) {
  const folder = path.join(home, 'runs');
  const children = new Map(); // run id → exited
  const asked = new Map(); // run id → when it was told to stop
  let claude;
  let working = null;
  let again = false;
  let stopped = false;

  const words = () => wordsFor(db, config());
  const active = () => db.prepare("SELECT * FROM plan_runs WHERE state IN ('running', 'stopping')").all();
  const base = (id) => path.join(folder, id);

  // The run ends and its task is held in one write: a crash in between would leave a task that another run takes without
  // the user. Only as it was seen: a run that got its pid since, or that ended, is left alone. `why`: it never started.
  function finish(each, why = null) {
    const outcome = why === null ? readOutcome(base(each.id)) : { failed: true, error: why.slice(0, MAX_ERROR), cost: null, turns: null, denied: [] };
    const at = now();
    const ended = transaction(db, () => {
      const row = db.prepare("SELECT * FROM plan_runs WHERE id = ? AND pid IS ? AND state IN ('running', 'stopping')").get(each.id, each.pid);
      if (!row) return false;
      const cut = row.state === 'stopping';
      db.prepare('UPDATE plan_runs SET state = ?, ended = ?, cost = ?, turns = ?, error = ?, pid = NULL WHERE id = ?')
        .run(cut ? 'stopped' : outcome.failed ? 'failed' : 'done', at, outcome.cost, outcome.turns, cut ? row.error : outcome.error, each.id);
      const task = db.prepare('SELECT status, session_id FROM plan_tasks WHERE plan = ? AND tid = ?').get(each.plan, each.tid);
      // Only the task this run had: one the user or another session took since is theirs.
      if (task?.status === 'in progress' && task.session_id === each.session_id) {
        const tr = words();
        const said = why === null || cut ? leftOpen(row, outcome, tr) : tr`Autopilot no pudo empezar: ${why}. Respondé para que vuelva a probar.`;
        blockTask(db, each.plan, each.tid, said, { actor: 'autopilot' }, at);
      }
      return true;
    });
    children.delete(each.id);
    asked.delete(each.id);
    if (ended) log(`autopilot: run ${each.id} ${why === null ? `ended${outcome.failed ? ' with an error' : ''}` : 'could not start'}`);
  }

  async function settle(settings) {
    let moved = false;
    for (const each of active()) {
      const exited = children.get(each.id);
      if (!each.pid && exited === undefined) {
        const pid = await findRun(each.session_id, platform, env);
        if (pid && db.prepare('UPDATE plan_runs SET pid = ? WHERE id = ? AND pid IS NULL').run(pid, each.id).changes) each.pid = pid;
      }
      const alive = exited === undefined ? Boolean(each.pid) && (await lineOf(each.pid, platform, env)).includes(each.session_id) : !exited;
      if (!alive) {
        finish(each);
        moved = true;
        continue;
      }
      if (each.state === 'running' && now() - each.started > settings.maxMinutes * 60_000) {
        db.prepare("UPDATE plan_runs SET state = 'stopping', error = 'timeout' WHERE id = ?").run(each.id);
        each.state = 'stopping';
        moved = true;
      }
      if (each.state !== 'stopping') continue;
      const since = asked.get(each.id);
      if (since === undefined) asked.set(each.id, now());
      if (since === undefined || now() - since > KILL_AFTER_MS) await stopRun(each.pid, since === undefined ? 'SIGTERM' : 'SIGKILL', platform, env);
    }
    return moved;
  }

  // Where the roadmap's work goes. A worktree is made once, from what the repo's folder has checked out then.
  async function workplace(plan) {
    if (!fs.existsSync(plan.folder)) return { error: words()`la carpeta ${plan.folder} ya no está` };
    if (!plan.identity) return { cwd: plan.folder, git: false };
    if (plan.worktree && fs.existsSync(plan.worktree)) return { cwd: plan.worktree, git: true };
    const branch = plan.branch ?? `fdeck/${plan.slug}`;
    const dir = path.join(plan.folder, '.claude', 'worktrees', `fdeck-${plan.slug}`);
    const git = (...args) => run('git', ['-C', plan.folder, ...args], { env, timeout: 120_000 });
    const there = (await git('show-ref', '--verify', '--quiet', `refs/heads/${branch}`)).code === 0;
    // Forced only where this roadmap's own worktree was removed by hand and git still lists it.
    const made = await git('worktree', 'add', ...(plan.worktree ? ['--force'] : []), ...(there ? [dir, branch] : ['-b', branch, dir]));
    if (made.code !== 0) return { error: words()`git no pudo crear el worktree: ${firstLine(made.stderr)}` };
    db.prepare('UPDATE plans SET branch = ?, worktree = ? WHERE id = ?').run(branch, dir, plan.id);
    return { cwd: dir, git: true };
  }

  async function start(plan, settings, held) {
    const id = randomUUID();
    const sessionId = randomUUID();
    const session = { tool: 'claude', sessionId };
    // The claim and the run are one write: from here on nobody else takes this task.
    const task = transaction(db, () => {
      // Looked at again here: another daemon, or the user, may have been first.
      if (active().some((each) => each.plan === plan.id) || waitsOn(db, readPlan(db, plan.id), { held })) return null;
      const claimed = claimNext(db, plan.id, { session, held, actor: 'autopilot' }, now());
      if (claimed.task) {
        db.prepare("INSERT INTO plan_runs (id, plan, tid, session_id, state, started) VALUES (?, ?, ?, ?, 'running', ?)")
          .run(id, plan.id, claimed.task.tid, sessionId, now());
      }
      return claimed.task;
    });
    if (!task) return false;
    const fail = (why) => finish({ id, plan: plan.id, tid: task.tid, session_id: sessionId, pid: null }, why);
    const place = await workplace(plan);
    if (place.error) return fail(place.error), true;
    fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
    const out = fs.openSync(`${base(id)}.json`, 'wx', 0o600);
    const err = fs.openSync(`${base(id)}.err`, 'wx', 0o600);
    try {
      const args = runArgs({ ref: `${plan.repo}/${plan.slug}:${task.tid}`, sessionId, git: place.git, settings });
      const options = { cwd: place.cwd, env: runEnv(env, writeShim(home, { platform })), detached: true, stdio: ['ignore', out, err], windowsHide: true };
      // The start and its pid are one write, so that nobody takes a run that is starting for one that is gone. Making the
      // worktree takes a while: the user may have stopped it meanwhile.
      const child = transaction(db, () => {
        if (!db.prepare("SELECT 1 FROM plan_runs WHERE id = ? AND state = 'running'").get(id)) return null;
        const started = launch(claude, args, options);
        if (started.pid) db.prepare('UPDATE plan_runs SET pid = ? WHERE id = ?').run(started.pid, id);
        return started;
      });
      if (!child) return fail('stopped'), true;
      if (!child.pid) {
        const error = await new Promise((resolve) => child.once('error', resolve));
        return fail(`no se pudo ejecutar claude (${error.code ?? error.name})`), true;
      }
      children.set(id, false);
      const ended = () => {
        if (!children.has(id)) return;
        children.set(id, true);
        if (!stopped) poke();
      };
      child.once('exit', ended);
      child.once('error', ended);
      child.unref();
      log(`autopilot: run ${id} started, pid ${child.pid}`);
    } finally {
      fs.closeSync(out);
      fs.closeSync(err);
    }
    return true;
  }

  async function step() {
    const { autopilot: settings, ...rest } = config();
    let moved = await settle(settings);
    if (settings.enabled && !stopped) {
      const wanting = db.prepare('SELECT id FROM plans WHERE autopilot = 1 ORDER BY created').all();
      if (wanting.length) {
        const dropped = new Set(listDrops(db).map((drop) => drop.path));
        const held = holder(home, rest, now());
        for (const { id } of wanting) {
          const running = active();
          if (stopped || running.length >= settings.parallel) break;
          if (dropped.has(planPath(id)) || running.some((each) => each.plan === id)) continue;
          const plan = readPlan(db, id);
          if (waitsOn(db, plan, { held })) continue;
          // Looked up again each time while it is missing: installing it is enough.
          claude ||= find(env, platform);
          if (!claude) break;
          moved = (await start(plan, settings, held)) || moved;
        }
      }
    }
    if (moved) changed();
  }

  // One step at a time; a poke during one is another step after it.
  function poke() {
    if (stopped) return working ?? Promise.resolve();
    if (working) {
      again = true;
      return working;
    }
    working = (async () => {
      do {
        again = false;
        try {
          await step();
        } catch (error) {
          log(`autopilot: failed (${error.code ?? error.name})`);
        }
      } while (again && !stopped);
    })().finally(() => (working = null));
    return working;
  }

  return {
    poke,
    // Whether Claude Code is there to be run; looked at when asked.
    available: () => Boolean((claude ||= find(env, platform))),
    // Old outputs go. What a run did is on its task and its branch.
    prune() {
      let names = [];
      try {
        names = fs.readdirSync(folder);
      } catch {
        return;
      }
      const running = new Set(active().map((each) => each.id));
      for (const name of names) {
        const file = path.join(folder, name);
        try {
          if (!running.has(name.split('.')[0]) && now() - fs.statSync(file).mtimeMs > KEPT_MS) fs.rmSync(file);
        } catch {
          // Next time.
        }
      }
    },
    // The runs go on without this process.
    async stop() {
      stopped = true;
      await working?.catch(() => {});
    },
  };
}

// Why autopilot is not starting the next task of a roadmap now, or null when it can: `you` (one of its own tasks waits for
// the user), `session` (somebody is on it), `done`, or `nothing` (what is left waits on a task nobody can start).
export function waitsOn(db, plan, { held }) {
  const open = plan.tasks.filter((task) => task.status !== 'done' && task.status !== 'dropped');
  if (!open.length) return plan.tasks.length ? 'done' : 'nothing';
  const ran = new Set(db.prepare('SELECT DISTINCT tid FROM plan_runs WHERE plan = ?').all(plan.id).map((each) => each.tid));
  if (open.some((task) => (task.status === 'needs you' || task.status === 'blocked') && ran.has(task.tid))) return 'you';
  // One in progress with no session is the user's, begun by hand.
  if (open.some((task) => task.status === 'in progress' && (!task.session_id || held(task)))) return 'session';
  return pickNext(plan.tasks, { held }) ? null : open.some((task) => task.status === 'needs you' || task.status === 'blocked') ? 'you' : 'nothing';
}
