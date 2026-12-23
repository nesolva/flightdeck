// What the board puts first (the rules are numbered by `priority`). Pull
// requests (`task.pulls`, `roadmap.releasePulls`) and sessions (`roadmap.sessions`) are added by the collectors;
// without them only rule 2 can match. Open questions are not waits: `openQuestions` gives them apart.
import { conflictOf, landedByPull } from './conflict.mjs';
import { CLOSED, ID_PATTERN, PARKED } from './parse.mjs';

const ROW_STATUSES = new Set(['needs you', 'changes asked', 'blocked']);
// What a dependency no longer holds anything back in.
const DELIVERED = new Set([...CLOSED, 'integrated']);

export const openRows = (roadmap) => roadmap.tasks.filter((task) => !CLOSED.has(task.status));
// The open rows that are not set aside: a parked row is shown, but it keeps nothing open and asks for nothing. Nor
// does a row whose pull request reached the default branch with no session still on it (`overtaken`): the file is
// late, the work is not.
export const activeRows = (roadmap) => openRows(roadmap).filter((task) => !PARKED.has(task.status) && !overtaken(roadmap, task));

// Whether a session may still be working on this row. `silent` may be dead, but it is not known to be.
const LIVE = new Set(['working', 'silent']);
export const hasLiveSession = (roadmap, task) =>
  (roadmap.sessions ?? []).some((session) => session.task?.ord === task.ord && LIVE.has(session.state));

export const overtaken = (roadmap, task) => landedByPull(task) && !hasLiveSession(roadmap, task);

const LINK = /\[([^\]]*)\]\([^()]*\)/g;
const COMMA_OUTSIDE_PARENTHESES = /,(?![^()]*\))/;
// One term of a `Depends on` cell that names a row: its id, maybe the status it has to reach and a note.
const REACHED = '(?:\\s+(?:[Ii]ntegrada|[Ii]ntegrated|[Mm]erged))?';
const TERM = new RegExp(`^(${ID_PATTERN})${REACHED}(?:\\s*\\([^()]*\\))?${REACHED}$`);
const NO_GATE = /^(?:none\.?|—|–|-)?$/i;

// The rows a `Depends on` cell names, or null when any term is not the id of one other row of this roadmap (free text,
// an unknown or repeated id, itself). An empty cell, `none` or a dash names no row: `[]`.
export function dependsRows(roadmap, task) {
  const cell = String(task.depends ?? '').trim();
  if (NO_GATE.test(cell)) return [];
  const rows = cell.replace(LINK, '$1').split(COMMA_OUTSIDE_PARENTHESES).map((term) => {
    const id = TERM.exec(term.trim())?.[1];
    const named = id ? roadmap.tasks.filter((each) => each.tid === id) : [];
    return named.length === 1 && named[0] !== task ? named[0] : null;
  });
  return rows.every(Boolean) ? rows : null;
}

// A blocked row that only waits for other rows of its roadmap asks nothing of you: those come first. Whatever does
// not read that way (free text, an id that is not one row here, a gate, a task file that did not read) leaves it
// waiting on you.
export function waitsOnRow(roadmap, task) {
  if (task.status !== 'blocked') return false;
  if (!task.detail && (task.link || task.file)) return false;
  if (!NO_GATE.test(task.detail?.gate ?? '')) return false;
  const rows = dependsRows(roadmap, task);
  return Boolean(rows?.some((row) => !DELIVERED.has(row.status)));
}

// The open questions of a roadmap, or null. A finished roadmap's questions are history.
export function openQuestions(roadmap) {
  const { ref, questions, error, replaced, snoozed } = roadmap;
  if (error || replaced || snoozed?.all || !questions.length || !activeRows(roadmap).length) return null;
  return { ref, count: questions.length, title: questions[0] };
}

// What a session asks of you, or null. `permission` comes before a question.
export function sessionNeed(session) {
  if (session.state === 'permission') return 'permission';
  return session.state === 'waiting' && session.reason === 'asked' ? 'asked' : null;
}

const itemOf = (session, status) => ({
  priority: 1,
  kind: 'session',
  ref: session.roadmap?.ref ?? null,
  id: session.task?.tid ?? null,
  status,
  tool: session.tool,
  sessionId: session.sessionId,
  title: session.title || session.branch || session.repo || session.cwd || '',
});

export function sessionItem(session) {
  const need = sessionNeed(session);
  return need ? itemOf(session, need) : null;
}

// The line of a session that waits on nothing itself, listed because one it started asks.
export const childAskedItem = (session) => itemOf(session, 'child asked');

const finished = (session) => session.state === 'ended' || (session.state === 'waiting' && session.reason === 'done');

export const failingNames = (pull) => [...(pull.checks?.failing ?? []), ...(pull.localFailing ?? []).map((s) => `localci ${s}`)];

export function needsYou(roadmap) {
  // `roadmap.snoozed` and `session.snoozed` come from `applySnoozes`.
  if (roadmap.error || roadmap.replaced || roadmap.snoozed?.all) return [];
  const { ref } = roadmap;
  const awake = (task) => !roadmap.snoozed?.tasks.has(task.tid);
  const sessions = roadmap.sessions ?? [];
  // Permission before asked, as the rule lists them.
  const asking = sessions
    .filter((session) => !session.snoozed)
    .map(sessionItem)
    .filter(Boolean)
    .sort((a, b) => (b.status === 'permission') - (a.status === 'permission'));

  const rows = roadmap.tasks
    .filter((task) => ROW_STATUSES.has(task.status) && awake(task) && !waitsOnRow(roadmap, task) && !overtaken(roadmap, task))
    .map((task) => ({
      priority: 2, kind: 'task', ref, id: task.tid, status: task.status, title: task.title, conflict: conflictOf(task),
      // What an own roadmap's task waits for, in the words of whoever stopped it.
      ...(roadmap.own ? { question: task.question ?? null } : {}),
    }));

  const readyRows = new Set();
  const ready = roadmap.tasks.filter(awake).flatMap((task) => {
    const open = (task.pulls ?? []).find((pull) => pull.state === 'OPEN');
    const mine = sessions.filter((s) => s.task && s.task.ord === task.ord);
    // A pull request with a failing check is not ready: it is listed as failing.
    if (task.status !== 'in progress' || !open || failingNames(open).length || !mine.length || !mine.every(finished)) return [];
    readyRows.add(task);
    return [{
      priority: 3, kind: 'ready', ref, id: task.tid, status: 'ready', pr: open.number, title: task.title,
      conflict: conflictOf(task),
    }];
  });

  // A gate on a row in progress that nothing works on is a step only you can do. A ready row says so already.
  const gates = roadmap.tasks.filter(awake).flatMap((task) => {
    const gate = task.detail?.gate ?? '';
    if (task.status !== 'in progress' || NO_GATE.test(gate) || readyRows.has(task) || hasLiveSession(roadmap, task)) return [];
    return [{ priority: 2, kind: 'gate', ref, id: task.tid, status: 'gate', title: task.title, gate }];
  });

  // One item per pull request: two tasks can share one.
  const failing = new Map();
  // `task` is null for a release pull request.
  const check = (pull, task, title) => {
    if (pull.state !== 'OPEN' || !failingNames(pull).length || failing.has(pull.url)) return;
    failing.set(pull.url, {
      priority: 4, kind: 'check', ref, id: task?.tid ?? null, status: 'failing', pr: pull.number,
      checks: failingNames(pull), title, conflict: task ? conflictOf(task) : null,
    });
  };
  activeRows(roadmap).filter(awake).forEach((task) => (task.pulls ?? []).forEach((pull) => check(pull, task, task.title)));
  (roadmap.releasePulls ?? []).forEach((pull) => check(pull, null, pull.title));
  return [...asking, ...rows, ...gates, ...ready, ...failing.values()];
}
