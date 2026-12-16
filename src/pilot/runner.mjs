// The one module that starts, lists, resumes, stops and removes background Claude sessions (`claude --bg`).
// It decides nothing: when to call it, and what to do with the answer, is the daemon's. It never keeps a prompt, a
// question or an answer, and it never runs a shell: every call is a file and an argument array.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readJson } from '../hooks/session-files.mjs';

export const CALL_TIMEOUT_MS = 20_000;
// A start can create its session late, so it gets less time than the 60 s a reservation lives, and when it runs out
// the child is killed before the caller lets the reservation go (A8).
export const START_TIMEOUT_MS = 45_000;
export const STOP_CHECKS = 5;
export const STOP_CHECK_MS = 1000;

const ID = /^[0-9a-f]{8}$/;
const STARTED = /backgrounded\s*·\s*([0-9a-f]{8})\b/i;
const ENDED_STATES = new Set(['done', 'failed', 'stopped']);
const API_DOWN = 'API unavailable';

const isText = (value) => typeof value === 'string' && value.trim() !== '';
const textOrNull = (value) => (typeof value === 'string' ? value : null);
// A word that starts with a dash would be read by `claude` as one of its own options.
const isOperand = (value) => isText(value) && !value.startsWith('-');
const firstLine = (text) => String(text).trim().split('\n')[0].slice(0, 160);

// Runs a program with an argument array, no shell and no terminal. Never rejects. On a timeout the child is killed.
export function run(file, args, { cwd, env = process.env, timeout = CALL_TIMEOUT_MS } = {}) {
  return new Promise((resolve) => {
    // A folder that is gone would read as a missing binary (ENOENT is the same for both).
    if (cwd && !fs.existsSync(cwd)) {
      resolve({ code: null, stdout: '', stderr: 'the folder is gone', missing: false, timedOut: false });
      return;
    }
    const child = execFile(
      file,
      args,
      { cwd, env, timeout, killSignal: 'SIGKILL', maxBuffer: 16 * 1024 * 1024 },
      (error, stdout, stderr) => {
        resolve({
          code: !error ? 0 : typeof error.code === 'number' ? error.code : null,
          stdout: stdout ?? '',
          stderr: stderr ?? '',
          missing: error?.code === 'ENOENT',
          timedOut: Boolean(error?.killed),
        });
      },
    );
    child.stdin?.on('error', () => {});
    child.stdin?.end();
  });
}

function isExecutable(file) {
  try {
    fs.accessSync(file, fs.constants.X_OK);
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

// `claude` in the PATH it is given, then `~/.local/bin/claude`. Null when neither exists.
export function findClaude(env = process.env) {
  const dirs = String(env.PATH ?? '').split(path.delimiter).filter(Boolean);
  const home = env.HOME || os.homedir();
  if (home) dirs.push(path.join(home, '.local', 'bin'));
  for (const dir of dirs) {
    const file = path.join(dir, 'claude');
    if (isExecutable(file)) return file;
  }
  return null;
}

// A2: what the turn of a background session is. An entry whose shape is not recognised is `busy`, the value that makes
// nobody act on it: reading it as dead would let a live session be resumed into a copy.
export function turnOf(entry) {
  const state = textOrNull(entry.state);
  const status = textOrNull(entry.status);
  const waitingFor = textOrNull(entry.waitingFor) ?? '';
  if (ENDED_STATES.has(state) || status === 'idle') return 'ended';
  if (waitingFor.startsWith('input needed')) return 'question';
  if (waitingFor.startsWith('permission prompt')) return 'permission';
  if (status === 'waiting') return 'waiting';
  return 'busy';
}

function parseAgents(stdout) {
  let parsed;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed)) return null;
  const agents = [];
  for (const entry of parsed) {
    if (!entry || typeof entry !== 'object' || entry.kind !== 'background') continue;
    const id = isText(entry.id) ? entry.id : null;
    const sessionId = isText(entry.sessionId) ? entry.sessionId : null;
    if (!id && !sessionId) continue;
    agents.push({
      id,
      sessionId,
      name: textOrNull(entry.name),
      cwd: textOrNull(entry.cwd),
      turn: turnOf(entry),
      // The process is still hosted until `state` says it is over: a turn that ended is not a session that is gone.
      alive: !ENDED_STATES.has(entry.state),
    });
  }
  return agents;
}

const startError = (result, extra = {}) => {
  if (result.missing) return { ok: false, reason: 'no-claude' };
  if (/Workspace not trusted/i.test(`${result.stdout}\n${result.stderr}`)) return { ok: false, reason: 'not-trusted' };
  return { ok: false, reason: 'failed', ...(result.timedOut ? { timedOut: true } : {}), ...extra };
};

// `claim(session)` is the daemon's compare-and-swap of the row `running` → `resuming` (A3). It answers true only to the
// one actor that changed the row. Without it nothing is resumed.
export function createRunner({
  run: exec = run,
  env = process.env,
  claim = null,
  startTimeoutMs = START_TIMEOUT_MS,
  callTimeoutMs = CALL_TIMEOUT_MS,
  stopChecks = STOP_CHECKS,
  stopCheckMs = STOP_CHECK_MS,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
} = {}) {
  // Runs `claude`. `missing: true` when there is no binary to run.
  async function claude(args, { cwd, timeout = callTimeoutMs } = {}) {
    const file = findClaude(env);
    if (!file) return { code: null, stdout: '', stderr: '', missing: true, timedOut: false };
    return exec(file, args, { cwd, env, timeout });
  }

  async function agents() {
    const result = await claude(['agents', '--json', '--all']);
    return result.code === 0 ? parseAgents(result.stdout) : null;
  }

  // A1
  async function start({ cwd, name, model, settings, prompt }) {
    if (!isText(cwd) || !isOperand(name) || !isOperand(model) || !isOperand(prompt)) return { ok: false, reason: 'failed' };
    const json = typeof settings === 'string' ? settings : JSON.stringify(settings ?? {});
    const result = await claude(
      ['--bg', '-n', name, '--model', model, '--permission-mode', 'auto', '--settings', json, prompt],
      { cwd, timeout: startTimeoutMs },
    );
    const id = result.code === 0 ? STARTED.exec(result.stdout)?.[1] : null;
    return id ? { ok: true, id: id.toLowerCase() } : startError(result);
  }

  // A2: null when `claude` does not answer, and then nobody decides anything.
  async function list() {
    const found = await agents();
    return found && found.map(({ alive, ...entry }) => entry);
  }

  async function stop(id) {
    if (!ID.test(String(id))) return { ok: false, reason: 'failed' };
    const result = await claude(['stop', id]);
    if (result.missing) return { ok: false, reason: 'no-claude' };
    return result.code === 0 ? { ok: true } : { ok: false, reason: 'failed' };
  }

  // A3. Claim the row, stop, check that it is not alive, and only then resume. `{ ok: false, reason }` with `reason`
  // `not-claimed` (another actor has the row; nothing was run), `no-claude`, `unknown` (the list did not answer),
  // `alive` (still alive after the stop; `--resume` was not called) or `failed`. On anything but `ok` the row is still
  // claimed, and giving it back is the caller's.
  async function resume({ id, sessionId, cwd }, text) {
    if (!ID.test(String(id)) || !isText(sessionId) || !isOperand(sessionId) || !isOperand(text)) return { ok: false, reason: 'failed' };
    if (typeof claim !== 'function' || !(await claim({ id, sessionId }))) return { ok: false, reason: 'not-claimed' };
    const stopped = await stop(id);
    if (stopped.reason === 'no-claude') return stopped;
    let alive = true;
    for (let check = 0; check < stopChecks && alive; check += 1) {
      if (check > 0) await sleep(stopCheckMs);
      const found = await agents();
      if (!found) return { ok: false, reason: 'unknown' };
      alive = found.some((entry) => entry.alive && (entry.sessionId === sessionId || entry.id === id));
    }
    if (alive) return { ok: false, reason: 'alive' };
    const result = await claude(['--bg', '--resume', sessionId, text], { cwd: isText(cwd) ? cwd : undefined, timeout: startTimeoutMs });
    const started = result.code === 0 ? STARTED.exec(result.stdout)?.[1] : null;
    return started ? { ok: true, id: started.toLowerCase() } : startError(result);
  }

  // A3: `claude rm <id>` and nothing else. With commits not pushed it refuses and says why; that answer is the
  // result, and `--discard-unpushed` and `--force-remove-worktree` are never passed.
  async function remove(id) {
    if (!ID.test(String(id))) return { ok: false, reason: 'failed' };
    const result = await claude(['rm', id]);
    if (result.missing) return { ok: false, reason: 'no-claude' };
    if (result.code === 0) return { ok: true };
    return { ok: false, reason: firstLine(result.stderr || result.stdout) || 'failed' };
  }

  // A2: true when the session's job file says the API is down, false when it says something else, null when the file
  // is missing, broken or of another shape. The jobs folder is not a stable interface: only one field is read.
  function apiDown(id) {
    if (!ID.test(String(id))) return null;
    const home = env.HOME || os.homedir();
    const state = readJson(path.join(home, '.claude', 'jobs', id, 'state.json'));
    if (typeof state?.needs !== 'string') return null;
    return state.needs.startsWith(API_DOWN);
  }

  return { start, list, resume, stop, remove, apiDown };
}
