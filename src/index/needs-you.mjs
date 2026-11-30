// What the board puts first (the rules are numbered by `priority`). Pull
// requests (`task.pulls`, `roadmap.releasePulls`) and sessions (`roadmap.sessions`) are added by the collectors;
// without them only rule 2 can match. Open questions are not waits: `openQuestions` gives them apart.
import { conflictOf } from './conflict.mjs';
import { ID_PATTERN } from './parse.mjs';

const ROW_STATUSES = new Set(['needs you', 'changes asked', 'blocked']);
const CLOSED = new Set(['merged', 'dropped', 'cancelled']);
// What a dependency no longer holds anything back in.
const DELIVERED = new Set([...CLOSED, 'integrated']);

export const openRows = (roadmap) => roadmap.tasks.filter((task) => !CLOSED.has(task.status));

const LINK = /\[([^\]]*)\]\([^()]*\)/g;
const COMMA_OUTSIDE_PARENTHESES = /,(?![^()]*\))/;
// One term of a `Depends on` cell that names a row: its id, maybe the status it has to reach and a note.
const REACHED = '(?:\\s+(?:[Ii]ntegrada|[Ii]ntegrated|[Mm]erged))?';
const TERM = new RegExp(`^(${ID_PATTERN})${REACHED}(?:\\s*\\([^()]*\\))?${REACHED}$`);
const NO_GATE = /^(?:none\.?|—|–|-)?$/i;

// A blocked row that only waits for other rows of its roadmap asks nothing of you: those come first. Whatever does
// not read that way (free text, an id that is not one row here, a gate, a task file that did not read) leaves it
// waiting on you.
export function waitsOnRow(roadmap, task) {
  if (task.status !== 'blocked') return false;
  if (!task.detail && (task.link || task.file)) return false;
  if (!NO_GATE.test(task.detail?.gate ?? '')) return false;
  const rows = String(task.depends ?? '').replace(LINK, '$1').split(COMMA_OUTSIDE_PARENTHESES).map((term) => {
    const id = TERM.exec(term.trim())?.[1];
    const named = id ? roadmap.tasks.filter((each) => each.tid === id) : [];
    return named.length === 1 && named[0] !== task ? named[0] : null;
  });
  return rows.every(Boolean) && rows.some((row) => !DELIVERED.has(row.status));
}

// The open questions of a roadmap, or null. A finished roadmap's questions are history.
export function openQuestions(roadmap) {
  const { ref, questions, error, snoozed } = roadmap;
  if (error || snoozed?.all || !questions.length || !openRows(roadmap).length) return null;
  return { ref, count: questions.length, title: questions[0] };
}

// What a session asks of you, or null. `permission` comes before a question.
export function sessionNeed(session) {
  if (session.state === 'permission') return 'permission';
  return session.state === 'waiting' && session.reason === 'asked' ? 'asked' : null;
}

export function sessionItem(session) {
  const need = sessionNeed(session);
  if (!need) return null;
  return {
    priority: 1,
    kind: 'session',
    ref: session.roadmap?.ref ?? null,
    id: session.task?.tid ?? null,
    status: need,
    tool: session.tool,
    sessionId: session.sessionId,
    title: session.title || session.branch || session.repo || session.cwd || '',
  };
}

const finished = (session) => session.state === 'ended' || (session.state === 'waiting' && session.reason === 'done');

const failingNames = (pull) => [...(pull.checks?.failing ?? []), ...(pull.localFailing ?? []).map((s) => `localci ${s}`)];

export function needsYou(roadmap) {
  // `roadmap.snoozed` and `session.snoozed` come from `applySnoozes`.
  if (roadmap.error || roadmap.snoozed?.all) return [];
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
    .filter((task) => ROW_STATUSES.has(task.status) && awake(task) && !waitsOnRow(roadmap, task))
    .map((task) => ({
      priority: 2, kind: 'task', ref, id: task.tid, status: task.status, title: task.title, conflict: conflictOf(task),
    }));

  const ready = roadmap.tasks.filter(awake).flatMap((task) => {
    const open = (task.pulls ?? []).find((pull) => pull.state === 'OPEN');
    const mine = sessions.filter((s) => s.task && s.task.ord === task.ord);
    // A pull request with a failing check is not ready: it is listed as failing.
    if (task.status !== 'in progress' || !open || failingNames(open).length || !mine.length || !mine.every(finished)) return [];
    return [{
      priority: 3, kind: 'ready', ref, id: task.tid, status: 'ready', pr: open.number, title: task.title,
      conflict: conflictOf(task),
    }];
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
  openRows(roadmap).filter(awake).forEach((task) => (task.pulls ?? []).forEach((pull) => check(pull, task, task.title)));
  (roadmap.releasePulls ?? []).forEach((pull) => check(pull, null, pull.title));
  return [...asking, ...rows, ...ready, ...failing.values()];
}
