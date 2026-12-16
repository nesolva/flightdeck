// `fdeck hook <tool> <event>`. It runs inside someone's agent session, so it prints nothing and never fails:
// printed text would cost tokens, and exit code 2 would block the prompt or keep the turn going.
import { homeDir } from '../index/config.mjs';
import { isCursorCaller, knownEvent, nextSession, sessionIdOf } from './events.mjs';
import { gitHead } from './git-head.mjs';
import { logLine, readJson, sessionFile, writeJson } from './session-files.mjs';

const STDIN_TIMEOUT_MS = 1000;
const STDIN_BYTES = 32 * 1024 * 1024;

export class HookError extends Error {}

export function readStdin(stdin) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    const fail = (reason) => {
      clearTimeout(timer);
      stdin.destroy();
      reject(new HookError(reason));
    };
    const timer = setTimeout(() => fail('stdin never closed'), STDIN_TIMEOUT_MS);
    stdin.on('data', (chunk) => {
      size += chunk.length;
      if (size > STDIN_BYTES) fail('payload too large');
      else chunks.push(Buffer.from(chunk));
    });
    stdin.on('error', () => fail('stdin failed'));
    stdin.on('end', () => {
      clearTimeout(timer);
      resolve(Buffer.concat(chunks).toString('utf8'));
    });
  });
}

export function parsePayload(input) {
  let payload;
  try {
    payload = JSON.parse(input);
  } catch {
    // Node's message quotes the input, which holds prompt text.
    throw new HookError('stdin is not JSON');
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new HookError('stdin is not a JSON object');
  return payload;
}

async function record(home, tool, event, stdin) {
  // The status line, not a session event: it keeps the plan's usage, not a session file.
  if (tool === 'claude' && event === 'usage') {
    const { runUsage } = await import('./usage.mjs');
    return runUsage(home, stdin);
  }
  if (!knownEvent(tool, event)) throw new HookError('unknown tool or event');
  const payload = parsePayload(await readStdin(stdin));
  if (isCursorCaller(tool, payload)) return;
  const sessionId = sessionIdOf(tool, payload);
  if (!sessionId) throw new HookError('no usable session id');
  const file = sessionFile(home, tool, sessionId);
  const previous = readJson(file);
  const next = nextSession(previous, { tool, event, sessionId, payload, now: new Date().toISOString() });
  if (next) writeJson(file, { ...next, ...gitHead(next.cwd) });
}

export async function runHook([tool = '', event = ''], { env = process.env, stdin = process.stdin, write } = {}) {
  // The one hook that may print, and only an answer the user gave in the app (decision 0006).
  if (tool === 'claude' && event === 'ask') {
    const { runAsk } = await import('./ask.mjs');
    return runAsk({ env, stdin, write });
  }
  let home = null;
  try {
    home = homeDir(env);
    await record(home, tool, event, stdin);
  } catch (error) {
    // Only this file's own words and error codes reach the log.
    const reason = error instanceof HookError ? error.message : (error?.code ?? error?.name ?? 'error');
    const label = knownEvent(tool, event) || (tool === 'claude' && event === 'usage') ? `${tool} ${event}` : '(unknown)';
    if (home) logLine(home, `hook ${label}: ${reason}`);
  }
  return 0;
}
