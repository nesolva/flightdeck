// A task row that says less than its pull requests do. It is shown beside the row: it changes no state and adds no item.
const MAY_BE_MERGED = new Set(['todo', 'in progress', 'blocked', 'ready', 'changes asked']);
const MAY_BE_OPEN = new Set(['blocked', 'todo']);

// 'open', 'merged' or null. A pull request that only a session found says nothing about the row, and one that could
// not be read may be open, so nothing is said of a merge beside it. What gh said before it failed is not in `pulls`.
export function conflictOf(task) {
  const pulls = (task.pulls ?? []).filter((pull) => !pull.viaSession);
  const some = (...states) => pulls.some((pull) => states.includes(pull.state));
  if (MAY_BE_OPEN.has(task.status) && some('OPEN')) return 'open';
  return MAY_BE_MERGED.has(task.status) && some('MERGED') && !some('OPEN', 'UNKNOWN') && !task.pullsIncomplete ? 'merged' : null;
}
