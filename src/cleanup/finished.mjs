// Which Claude sessions are finished though nobody ran `fdeck close`. Pure: it reads only what it is given, and asks
// about a worktree through `changed`, only for a session that would be listed.
import { landedByPull } from '../index/conflict.mjs';
import { linkSession, shipStepOf } from '../index/link.mjs';
import { CLOSED, ID_PATTERN } from '../index/parse.mjs';
import { targetKey } from '../index/snoozes.mjs';

// How long a session must be quiet before one that only looks finished is listed.
const QUIET_MS = 2 * 24 * 60 * 60 * 1000;

const TITLE_TASK = new RegExp(`^\\s*(${ID_PATTERN})\\b`);
const delivered = (task) => CLOSED.has(task.status) || task.status === 'integrated';

// The row a session works on, or null: the one the board linked it to, or else one of a finished roadmap, which the
// board does not link. A link that is only probable says nothing. In a finished roadmap a title such as `T-01` names
// one of many, so the session must be older than the roadmap's last change (one started later is other work) and
// no running roadmap may have a row it could mean.
function rowOf(session, roadmaps) {
  if (!session.identity) return null;
  if (session.task && !session.probably) {
    const roadmap = roadmaps.find((r) => r.path === session.roadmap.path);
    const task = roadmap?.tasks.find((t) => t.ord === session.task.ord);
    if (task) return { roadmap, task };
  }
  const mine = roadmaps.filter((r) => r.identity === session.identity);
  const titled = TITLE_TASK.exec(session.title ?? '')?.[1];
  const means = (task) => task.tid === titled || (Boolean(session.branch) && task.detail?.branch === session.branch);
  const open = linkSession(session, mine);
  if (open) return open.probably ? null : open;
  if (mine.some((r) => r.state !== 'done' && !r.replaced && r.tasks.some(means))) return null;
  const done = mine.filter((r) => r.state === 'done');
  const past = linkSession(session, done.map((r) => ({ ...r, state: 'past' })));
  if (!past || past.probably) return null;
  const roadmap = done.find((r) => r.path === past.roadmap.path);
  return session.createdAt != null && session.createdAt <= roadmap.mtime ? { roadmap, task: past.task } : null;
}

// Ship steps are judged by their mode, never as the worker of a row.
const workerRow = (session, roadmaps) => (shipStepOf(session.title) ? null : rowOf(session, roadmaps));

const sameRow = (a, b) => a.roadmap.path === b.roadmap.path && a.task.ord === b.task.ord;

function rowReason({ task }) {
  if (delivered(task)) return `row ${task.tid} is ${task.status}`;
  return landedByPull(task) ? `the pull request of ${task.tid} reached the default branch` : null;
}

// Why a `gutix:ship` step has nothing left to do, or null. `handoff` and `status` leave no mark in the rows.
function stepReason(session, step, roadmaps) {
  const named = roadmaps.filter((r) => r.identity === session.identity && r.slug === step.slug);
  if (!session.identity || named.length !== 1) return null;
  const [roadmap] = named;
  const { tasks } = roadmap;
  if (roadmap.error || roadmap.replaced || !tasks.length) return null;
  const over =
    (step.mode === 'dispatch' && !tasks.some((t) => t.status === 'todo' || t.status === 'ready')) ||
    (step.mode === 'integrate' && tasks.every(delivered)) ||
    (step.mode === 'release' && roadmap.state === 'done');
  if (!over) return null;
  const said = {
    dispatch: 'no row is left to dispatch',
    integrate: 'every row is integrated or closed',
    release: 'the roadmap is done',
  }[step.mode];
  return `${step.mode} of ${roadmap.ref}: ${said}`;
}

function proven(session, sessions, roadmaps, rows) {
  const link = rows.get(session);
  const step = shipStepOf(session.title);
  const byRow = link && rowReason(link);
  if (byRow) return byRow;
  const byStep = step && stepReason(session, step, roadmaps);
  if (byStep) return byStep;
  const replaced = link && session.createdAt != null && sessions.some((other) => {
    if (other.sessionId === session.sessionId || !(other.createdAt > session.createdAt)) return false;
    const theirs = rows.get(other);
    return Boolean(theirs) && sameRow(link, theirs);
  });
  if (replaced) return `a later session took ${link.task.tid}`;
  const states = session.prStates ?? [];
  return states.length && states.every((s) => s === 'MERGED' || s === 'CLOSED') ? 'its pull requests are merged or closed' : null;
}

// A ship step whose roadmap is in no repo of the index any more: nothing proves it finished.
function likely(session, roadmaps, now) {
  const step = shipStepOf(session.title);
  if (!step || roadmaps.some((r) => r.slug === step.slug)) return null;
  const last = Math.max(Date.parse(session.lastEvent) || 0, Date.parse(session.since) || 0);
  if (!last || now - last < QUIET_MS) return null;
  return `no roadmap "${step.slug}" is indexed any more, and it has been quiet for 2 days`;
}

// Working, maybe working, or waiting on an answer or an approval.
const busy = (session) =>
  session.state === 'working' || session.state === 'silent' || session.state === 'permission' || session.pending ||
  (session.state === 'waiting' && session.reason === 'asked');

// Whether the user snoozed or pinned it, its row or its roadmap. `keys` are those of the snoozes and pins.
function kept(session, link, keys) {
  const targets = [{ kind: 'session', tool: 'claude', sessionId: session.sessionId }];
  if (link) {
    const { path } = link.roadmap;
    targets.push({ kind: 'roadmap', path }, { kind: 'task', path, tid: link.task.tid });
  }
  return targets.some((target) => keys.has(targetKey(target)));
}

// `sessions`: every Claude session known, as { sessionId, identity, title, branch, createdAt, prStates } and, for the
// ones that can be listed (`candidate`: open in the app, with a state from the hooks), { state, reason, pending,
// since, lastEvent, cwd }. The others only count as a later session of a row. `changed(cwd)` says whether that
// worktree has changes; one that cannot be asked counts as changed. Returns { session, task, reason, certainty }.
export async function finishedSessions({ sessions, roadmaps, keys = new Set(), changed, now }) {
  const rows = new Map(sessions.map((session) => [session, workerRow(session, roadmaps)]));
  const found = sessions.flatMap((session) => {
    if (!session.candidate || busy(session)) return [];
    const link = rows.get(session);
    if (kept(session, link, keys)) return [];
    const sure = proven(session, sessions, roadmaps, rows);
    const reason = sure ?? likely(session, roadmaps, now);
    if (!reason) return [];
    return [{ session, task: link ? `${link.roadmap.ref}:${link.task.tid}` : null, reason, certainty: sure ? 'proven' : 'likely' }];
  });
  const clean = await Promise.all(found.map(async ({ session }) => {
    try {
      return (await changed(session.cwd)) === false;
    } catch {
      return false;
    }
  }));
  return found.filter((_, i) => clean[i]);
}
