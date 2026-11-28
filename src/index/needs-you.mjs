// What the board puts first (conventions.md, Derived "needs you"). `priority` is the rule's number there: 1 and
// 3 need sessions, 3 and 4 need pull requests, and arrive with those sources.
const ROW_STATUSES = new Set(['needs you', 'changes asked', 'blocked']);

export function needsYou(roadmap) {
  if (roadmap.error) return [];
  const rows = roadmap.tasks
    .filter((task) => ROW_STATUSES.has(task.status))
    .map((task) => ({ priority: 2, kind: 'task', ref: roadmap.ref, id: task.tid, status: task.status, title: task.title }));
  const questions = roadmap.questions.length
    ? [{ priority: 5, kind: 'question', ref: roadmap.ref, count: roadmap.questions.length, title: roadmap.questions[0] }]
    : [];
  return [...rows, ...questions];
}
