// What a live session is doing now and what it means to do next, from what the tools already keep on this machine: Claude
// Code's task lists (`~/.claude/tasks`) and the end of each session's transcript. Neither is a documented format: they are
// only ever read, and anything in another shape reads as nothing. Of a transcript, only the name of the last tool, the
// name of the file it touches, the short description an agent gives a command, and the steps of its own to-do list are
// taken: never what anyone wrote, a command, or what came back. It stays in memory: not in the index, not in the log.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expandHome } from './config.mjs';

const FIRST_BYTES = 512 * 1024;
const MAX_BYTES = 4 * 1024 * 1024;
const MAX_TEXT = 140;
const MAX_STEPS = 60;
const KEPT = 200;

export const claudeDir = (env) => path.resolve(expandHome(env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude')));
export const codexDir = (env) => path.resolve(expandHome(env.CODEX_HOME || path.join(os.homedir(), '.codex')));

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const short = (value) => {
  if (typeof value !== 'string') return null;
  const flat = value.replace(/[\0-\x1f\x7f]+/g, ' ').replace(/\s+/g, ' ').trim();
  return flat ? (flat.length > MAX_TEXT ? `${flat.slice(0, MAX_TEXT - 1)}…` : flat) : null;
};
const fileName = (value) => (typeof value === 'string' && value ? short(value.split(/[\\/]/).pop()) : null);

// { now, next, done, total } from steps of { text, active, status }, or null when there is none.
function progressOf(steps) {
  const known = steps.filter((step) => step.text);
  if (!known.length) return null;
  const running = known.find((step) => step.status === 'in_progress');
  return {
    now: running ? (running.active ?? running.text) : null,
    next: known.find((step) => step.status === 'pending')?.text ?? null,
    done: known.filter((step) => step.status === 'completed').length,
    total: known.length,
  };
}

// ---- Claude Code's own task list, one folder per session ----

const TASK_FILE = /^\d+\.json$/;

export function readTasks(dir, sessionId) {
  const folder = path.join(dir, 'tasks', sessionId);
  let names;
  try {
    names = fs.readdirSync(folder).filter((name) => TASK_FILE.test(name)).sort((a, b) => parseInt(a, 10) - parseInt(b, 10)).slice(0, MAX_STEPS);
  } catch {
    return null;
  }
  const tasks = names.flatMap((name) => {
    try {
      const task = JSON.parse(fs.readFileSync(path.join(folder, name), 'utf8'));
      return isObject(task) ? [task] : [];
    } catch {
      return [];
    }
  });
  const open = new Set(tasks.filter((task) => task.status !== 'completed').map((task) => String(task.id)));
  const waits = (task) => Array.isArray(task.blockedBy) && task.blockedBy.some((id) => open.has(String(id)));
  return progressOf(tasks.map((task) => ({
    text: short(task.subject), active: short(task.activeForm),
    status: task.status === 'pending' && waits(task) ? 'waiting' : task.status,
  })));
}

// ---- the transcript ----

const todoSteps = (list, name) => (Array.isArray(list) ? list.filter(isObject).slice(0, MAX_STEPS).map((step) => ({
  text: short(step[name]), active: short(step.activeForm), status: step.status,
})) : []);

const CLAUDE_VERBS = {
  Edit: 'edit', Write: 'edit', MultiEdit: 'edit', NotebookEdit: 'edit', Read: 'read', Grep: 'search', Glob: 'search', Bash: 'run', PowerShell: 'run',
  Task: 'agent', Agent: 'agent', WebFetch: 'web', WebSearch: 'web', AskUserQuestion: 'ask', ExitPlanMode: 'plan',
};
const QUIET = new Set(['TaskCreate', 'TaskUpdate', 'TaskList', 'TaskGet', 'ToolSearch']);

// What one line of a transcript says, as { at?, act?, steps? }.
function claudeLine(entry) {
  // A side thread's line is its own agent's work.
  if (entry.type !== 'assistant' || entry.isSidechain || !Array.isArray(entry.message?.content)) return null;
  const out = {};
  for (const part of entry.message.content) {
    if (part?.type !== 'tool_use' || typeof part.name !== 'string') continue;
    const input = isObject(part.input) ? part.input : {};
    if (part.name === 'TodoWrite') out.steps = todoSteps(input.todos, 'content');
    else if (!QUIET.has(part.name)) {
      const verb = CLAUDE_VERBS[part.name] ?? 'tool';
      const what = verb === 'tool' ? short(part.name.replace(/^mcp__/, '').replaceAll('__', ' · '))
        : verb === 'run' || verb === 'agent' ? short(input.description) : fileName(input.file_path ?? input.notebook_path);
      out.act = { verb, what };
    }
  }
  return out.act || out.steps ? { ...out, at: Date.parse(entry.timestamp) || null } : null;
}

const parsed = (value) => {
  try {
    const found = JSON.parse(value);
    return isObject(found) ? found : {};
  } catch {
    return {};
  }
};

const PATCHED = /^\*\*\* (?:Update|Add|Delete) File: (.+)$/m;

function codexLine(entry) {
  const call = entry.type === 'response_item' ? entry.payload : null;
  if (!isObject(call) || !['function_call', 'custom_tool_call', 'local_shell_call'].includes(call.type)) return null;
  const at = Date.parse(entry.timestamp) || null;
  const input = typeof call.arguments === 'string' ? parsed(call.arguments) : {};
  if (call.name === 'update_plan') return { at, steps: todoSteps(input.plan, 'step') };
  if (call.name === 'apply_patch') return { at, act: { verb: 'edit', what: fileName(PATCHED.exec(String(call.input ?? input.input ?? ''))?.[1]) } };
  const runs = call.type === 'local_shell_call' || /shell|exec/.test(call.name ?? '');
  return { at, act: runs ? { verb: 'run', what: null } : { verb: 'tool', what: short(call.name) } };
}

const LINES = { claude: claudeLine, codex: codexLine };

// Reads a transcript's end once, and from then on only what was added to it. `read(file, tool)` returns
// { act: { verb, what, at } | null, steps: { now, next, done, total } | null }.
export function createTranscripts() {
  const held = new Map();
  return function read(file, tool) {
    const take = LINES[tool];
    if (!file || !take) return { act: null, steps: null };
    let stat;
    try {
      stat = fs.statSync(file);
    } catch {
      held.delete(file);
      return { act: null, steps: null };
    }
    let state = held.get(file);
    // Shorter than it was: another file under the same name.
    if (!state || stat.size < state.end) state = { end: Math.max(0, stat.size - FIRST_BYTES), cut: stat.size > FIRST_BYTES, act: null, steps: null };
    if (stat.size > state.end) {
      if (stat.size - state.end > MAX_BYTES) Object.assign(state, { end: stat.size - MAX_BYTES, cut: true });
      const bytes = Buffer.alloc(stat.size - state.end);
      let got = 0;
      try {
        const fd = fs.openSync(file, 'r');
        try {
          got = fs.readSync(fd, bytes, 0, bytes.length, state.end);
        } finally {
          fs.closeSync(fd);
        }
      } catch {
        // Read again next time.
      }
      // Only whole lines: the last one may still be being written.
      const last = bytes.lastIndexOf(10, got - 1);
      if (got > 0 && last >= 0) {
        const lines = bytes.toString('utf8', 0, last).split('\n');
        if (state.cut) lines.shift();
        state.cut = false;
        for (const line of lines) {
          // Most lines are large and hold no call: they are not even parsed.
          if (!/tool_use|_call"/.test(line)) continue;
          const found = take(parsed(line));
          if (found?.act) state.act = { ...found.act, at: found.at };
          if (found?.steps) state.steps = progressOf(found.steps);
        }
        state.end += last + 1;
      }
    }
    held.delete(file);
    held.set(file, state);
    if (held.size > KEPT) held.delete(held.keys().next().value);
    return { act: state.act, steps: state.steps };
  };
}

const LIVE = new Set(['working', 'silent', 'permission', 'waiting']);
const transcripts = createTranscripts();

// { now, next, done, total, act } of one session's row, or null when nothing is known.
export function activityOf({ tool, session_id: sessionId, transcript_path: transcript, state }, { env }) {
  if (!LIVE.has(state)) return null;
  const { act, steps } = transcripts(transcript, tool);
  const list = (tool === 'claude' ? readTasks(claudeDir(env), sessionId) : null) ?? steps;
  // A list that is all done says nothing about now.
  const left = list && list.done < list.total ? list : null;
  return act || left ? { now: left?.now ?? null, next: left?.next ?? null, done: left?.done ?? 0, total: left?.total ?? 0, act } : null;
}
