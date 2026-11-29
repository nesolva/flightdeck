// What the board puts first (conventions.md, Derived "needs you"). `priority` is the rule's number there. Pull
// requests (`task.pulls`, `roadmap.releasePulls`) and sessions (`roadmap.sessions`) are added by the collectors;
// without them only rules 2 and 5 can match.
const ROW_STATUSES = new Set(['needs you', 'changes asked', 'blocked']);
const CLOSED = new Set(['merged', 'dropped', 'cancelled']);

export const openRows = (roadmap) => roadmap.tasks.filter((task) => !CLOSED.has(task.status));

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
    .filter((task) => ROW_STATUSES.has(task.status) && awake(task))
    .map((task) => ({ priority: 2, kind: 'task', ref, id: task.tid, status: task.status, title: task.title }));

  const ready = roadmap.tasks.filter(awake).flatMap((task) => {
    const open = (task.pulls ?? []).find((pull) => pull.state === 'OPEN');
    const mine = sessions.filter((s) => s.task && s.task.ord === task.ord);
    if (task.status !== 'in progress' || !open || !mine.length || !mine.every(finished)) return [];
    return [{ priority: 3, kind: 'ready', ref, id: task.tid, status: 'ready', pr: open.number, title: task.title }];
  });

  // One item per pull request: two tasks can share one.
  const failing = new Map();
  const check = (pull, id, title) => {
    if (pull.state !== 'OPEN' || !failingNames(pull).length || failing.has(pull.url)) return;
    failing.set(pull.url, { priority: 4, kind: 'check', ref, id, status: 'failing', pr: pull.number, checks: failingNames(pull), title });
  };
  openRows(roadmap).filter(awake).forEach((task) => (task.pulls ?? []).forEach((pull) => check(pull, task.tid, task.title)));
  (roadmap.releasePulls ?? []).forEach((pull) => check(pull, null, pull.title));

  // A finished roadmap's questions are history: it can reach `done`.
  const questions =
    roadmap.questions.length && openRows(roadmap).length
      ? [{ priority: 5, kind: 'question', ref, count: roadmap.questions.length, title: roadmap.questions[0] }]
      : [];
  return [...asking, ...rows, ...ready, ...failing.values(), ...questions];
}
