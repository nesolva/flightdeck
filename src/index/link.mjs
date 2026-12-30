// Which task a session is working on. First match wins.
import { CLOSED, ID_PATTERN } from './parse.mjs';

const TITLE_TASK = new RegExp(`^\\s*(${ID_PATTERN})\\b`);
// An id links only when a row has it, so a look-alike such as `UTF-8` names nothing.
const NAMED_TASK = new RegExp(`\\b${ID_PATTERN}\\b`, 'g');
// gutix:ship renames its own sessions `<Mode> <slug> p<n>: <tasks>`.
const SHIP_STEP = /^\s*(dispatch|integrate|release|handoff|status)\s+(\S+)\s+p\d+[a-z]?\b/i;
// The same title without its phase, which some write: only the colon after the slug tells it from any other title.
const SHIP_TITLE = /^\s*(?:dispatch|integrate|release|handoff|status)\s+(\S+?)(?:\s+p\d+[a-z]?\b|\s*:)/i;
// A row in one of these has no open pull request any more.
const NOT_OPEN = new Set([...CLOSED, 'integrated']);

export const isShipStep = (title) => SHIP_STEP.test(title ?? '');
// The mode (lower case) and the roadmap slug a `gutix:ship` title names, or null for any other title.
export function shipStepOf(title) {
  const found = SHIP_STEP.exec(title ?? '');
  return found ? { mode: found[1].toLowerCase(), slug: found[2] } : null;
}
// `pull` is one only gh knows about (`openPull`): the row names none yet.
export const hasOpenPr = (task, pull = null) => !NOT_OPEN.has(task.status) && (task.prs.length > 0 || pull !== null);

// A linked session's open pull request among its repo's `pulls`: the one from the task file's branch, else the one
// from the session's own branch (a worker's head is its worktree's branch). A weak link says nothing about either.
export function openPull(link, session, pulls) {
  if (!link || link.probably || NOT_OPEN.has(link.task.status)) return null;
  const { branch, baseBranch } = link.task.detail ?? {};
  const planned = pulls.find((p) => branch && p.headRefName === branch && (!baseBranch || p.baseRefName === baseBranch));
  if (planned) return planned;
  // The main checkout can sit on a release branch, whose pull request belongs to no single task.
  if (session.mainCheckout || !session.branch) return null;
  return pulls.find((p) => p.headRefName === session.branch) ?? null;
}

// The task of an own roadmap this session said it is on (`fdeck task start`): no guess. The one in progress first, then
// the one it touched last, which it may well have finished.
function claimed({ tool, sessionId }, roadmaps) {
  if (!sessionId) return null;
  const mine = roadmaps.filter((roadmap) => roadmap.own && !roadmap.replaced).flatMap((roadmap) => roadmap.tasks
    .filter((task) => task.claim?.sessionId === sessionId && task.claim.tool === tool).map((task) => ({ roadmap, task })));
  const open = ({ task }) => (task.status === 'in progress' ? 2 : NOT_OPEN.has(task.status) ? 0 : 1);
  const [found] = mine.sort((a, b) => open(b) - open(a) || b.task.touched - a.task.touched);
  return found ? { ...found, via: 'claim', probably: false } : null;
}

// Whether a title says the session is on something other than this task: another task's id, or a step of another roadmap.
// A ticket's key (`ACME-1637`) reads like an id too: only one letter, or the letters this roadmap uses, make it a task.
function namesOther(title, titled, { roadmap, task }) {
  const letters = titled?.split('-')[0];
  if (letters?.length === 1 || (letters && roadmap.tasks.some((each) => each.tid?.startsWith(`${letters}-`)))) return titled !== task.tid;
  const slug = SHIP_TITLE.exec(title ?? '')?.[1];
  return Boolean(slug) && roadmap.ref.split('/').at(-1) !== slug;
}

// `session`: { identity, title, branch, mainCheckout, tool, sessionId }. `pulls`: open pull requests of that repo, as the gh cache
// holds them.
export function linkSession(session, roadmaps, { pulls = [] } = {}) {
  const own = claimed(session, roadmaps);
  if (own) return own;
  if (!session.identity) return null;
  const live = roadmaps.filter((r) => r.identity === session.identity && !r.error && !r.replaced && r.state !== 'done');
  const tasks = live.flatMap((roadmap) => roadmap.tasks.map((task) => ({ roadmap, task })));
  const only = (found, via) => (found.length === 1 ? { ...found[0], via, probably: false } : null);

  const titled = TITLE_TASK.exec(session.title ?? '')?.[1];
  const byTitle = titled && only(live.flatMap((roadmap) => {
    const task = roadmap.tasks.find((t) => t.tid === titled);
    return task ? [{ roadmap, task }] : [];
  }), 'title');
  if (byTitle) return byTitle;

  if (session.branch) {
    const byBranch = only(tasks.filter(({ task }) => task.detail?.branch === session.branch), 'branch');
    if (byBranch) return byBranch;
    const named = new Set(
      pulls.filter((pr) => pr.headRefName === session.branch)
        .flatMap((pr) => `${pr.title}\n${pr.body}`.match(NAMED_TASK) ?? []),
    );
    const byPull = only(tasks.filter(({ task }) => named.has(task.tid)), 'pr');
    if (byPull) return byPull;
  }

  if (!session.mainCheckout) return null;
  const busy = live.filter((r) => r.tasks.some((t) => t.status === 'in progress'));
  if (busy.length !== 1) return null;
  // With several tasks in progress there is no telling which one this is, so it stays loose.
  const running = busy[0].tasks.filter((t) => t.status === 'in progress');
  const guess = { roadmap: busy[0], task: running[0], via: 'checkout', probably: true };
  // A task some other session claimed is that one's.
  return running.length === 1 && !running[0].claim && !namesOther(session.title, titled, guess) ? guess : null;
}
