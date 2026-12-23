// Maps one hook call to the session's next record.
// Pure, and the only place that sees a payload: it copies ids, paths and the title, and reduces everything else
// to a state, a reason and booleans. Prompt, tool input, message and command text never leave this file.
import { asksQuestion } from './question.mjs';

// Tools that ask the user something. A permission request for one is a question, not an approval.
const QUESTION_TOOLS = new Set(['AskUserQuestion', 'ExitPlanMode']);
const WRAP_UP = 'mcp__ccd_turn__wrap_up';

export const CLAUDE_MATCHER = [WRAP_UP, ...QUESTION_TOOLS].join('|');

const text = (value) => (typeof value === 'string' && value ? value : null);

const working = () => ({ state: 'working', reason: null, pending: false });
const ended = () => ({ state: 'ended', reason: null, pending: false });
// A null reason is for the index to decide: `done` or `idle`, from the linked task.
const waiting = (reason = null) => ({ state: 'waiting', reason, pending: false });

function sessionStart(previous, payload) {
  if (previous && previous.state !== 'ended') {
    // Auto-compaction starts a "new session" in the middle of a turn.
    if (payload.source === 'compact') return {};
    if (previous.state === 'waiting' && !previous.pending) return {};
  }
  return waiting();
}

function stop(previous, payload) {
  const askedFlag = Boolean(previous?.askedFlag);
  if (askedFlag || asksQuestion(payload.last_assistant_message)) return waiting('asked');
  const running = Array.isArray(payload.background_tasks) && payload.background_tasks.some((t) => t?.status === 'running');
  const crons = Array.isArray(payload.session_crons) && payload.session_crons.length > 0;
  // It will wake by itself.
  return waiting(running || crons ? 'idle' : null);
}

// `pending`: the turn is still open, waiting on the user. Only then can the transcript's mtime clear the state.
function permissionRequest(previous, payload) {
  return QUESTION_TOOLS.has(payload.tool_name)
    ? { state: 'waiting', reason: 'asked', pending: true }
    : { state: 'permission', reason: null, pending: true };
}

function postToolUse(previous, payload, now) {
  const name = payload.tool_name;
  if (name !== WRAP_UP && !QUESTION_TOOLS.has(name)) return null;
  const asked = name === WRAP_UP && Boolean(text(payload.tool_input?.ask)) && payload.tool_input.blocked === true;
  // `toolEvent` is the lasting proof the hook fired: the Stop that follows overwrites `lastEvent`.
  return { ...working(), askedFlag: asked, toolEvent: { name, at: now } };
}

const EVENTS = {
  claude: {
    SessionStart: sessionStart,
    UserPromptSubmit: () => ({ ...working(), askedFlag: false }),
    PermissionRequest: permissionRequest,
    PostToolUse: postToolUse,
    Stop: stop,
    StopFailure: stop,
    SessionEnd: ended,
  },
  // Codex sends the same names and the same fields.
  codex: {
    SessionStart: sessionStart,
    UserPromptSubmit: () => ({ ...working(), askedFlag: false }),
    PermissionRequest: permissionRequest,
    Stop: stop,
    // The user cut the turn: it is theirs to go on.
    Interrupt: () => waiting(),
    SessionEnd: ended,
  },
  cursor: {
    beforeSubmitPrompt: () => ({ ...working(), askedFlag: false }),
    stop,
    sessionEnd: ended,
  },
};

export const knownEvent = (tool, event) => Object.hasOwn(EVENTS, tool) && Object.hasOwn(EVENTS[tool], event);

// The session id becomes a file name, so nothing that could leave the folder gets through.
export function sessionIdOf(tool, payload) {
  const id = tool === 'cursor' ? payload.conversation_id : payload.session_id;
  return typeof id === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(id) ? id : null;
}

// Cursor also runs Claude Code's hooks: counted there, each Cursor session would show up twice.
export const isCursorCaller = (tool, payload) => tool === 'claude' && payload.cursor_version !== undefined;

// Returns the next record, or null when this call changes nothing. `now` is an ISO time.
export function nextSession(previous, { tool, event, sessionId, payload, now }) {
  const change = EVENTS[tool][event](previous, payload, now);
  if (!change) return null;
  const before = previous ?? {};
  const next = { askedFlag: false, pending: false, reason: null, ...before, ...change };
  const moved = ['state', 'reason', 'pending'].some((key) => before[key] !== next[key]);
  // A second approval request is a new wait: an older `since` would let the transcript clear it at once.
  const since = moved || event === 'PermissionRequest' || !before.since ? now : before.since;
  const cwd = text(tool === 'cursor' ? payload.workspace_roots?.[0] : payload.cwd) ?? before.cwd ?? null;
  return {
    tool,
    sessionId,
    state: next.state,
    reason: next.reason,
    pending: next.pending,
    askedFlag: next.askedFlag,
    since,
    lastEvent: now,
    cwd,
    title: text(payload.session_title) ?? before.title ?? null,
    transcriptPath: tool !== 'cursor' ? (text(payload.transcript_path) ?? before.transcriptPath ?? null) : null,
    toolEvent: next.toolEvent ?? null,
  };
}
