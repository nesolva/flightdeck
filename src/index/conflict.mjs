// A task row that says less than its pull requests do. It is shown beside the row and adds no item. For the roadmap's
// state it counts twice: a row whose work is on the default branch keeps nothing open (`landedByPull`), and a row whose
// pull request is merged is not being worked on (`roadmapState`).
const MAY_BE_MERGED = new Set(['todo', 'in progress', 'blocked', 'ready', 'changes asked']);
const MAY_BE_OPEN = new Set(['blocked', 'todo']);
// `integrated` is right while its pull request is in a release branch, and late once that reached the default branch.
const MAY_HAVE_LANDED = new Set([...MAY_BE_MERGED, 'integrated']);

// A pull request that only a session found says nothing about the row.
const named = (task) => (task.pulls ?? []).filter((pull) => !pull.viaSession);
// One that could not be read may be open, so nothing is said of a merge beside it. What gh said before it failed is
// not in `pulls`.
function mergedOnly(task) {
  const pulls = named(task);
  const some = (...states) => pulls.some((pull) => states.includes(pull.state));
  return some('MERGED') && !some('OPEN', 'UNKNOWN') && !task.pullsIncomplete;
}

// Whether the row's work is on its repo's default branch, whatever the row says: each of its merged pull requests got
// there (`pull.landed`, set by the collector). Unknown is no, and so is an open pull request a session found: more
// work is on its way.
export const landedByPull = (task) =>
  MAY_HAVE_LANDED.has(task.status) &&
  mergedOnly(task) &&
  !(task.pulls ?? []).some((pull) => pull.state === 'OPEN') &&
  named(task).filter((pull) => pull.state === 'MERGED').every((pull) => pull.landed === true);

// 'open', 'merged' or null.
export function conflictOf(task) {
  if (MAY_BE_OPEN.has(task.status) && named(task).some((pull) => pull.state === 'OPEN')) return 'open';
  return (MAY_BE_MERGED.has(task.status) && mergedOnly(task)) || landedByPull(task) ? 'merged' : null;
}
