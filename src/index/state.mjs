// Roadmap states. Computed when read, since `stuck` depends on the current time.
import { conflictOf } from './conflict.mjs';
import { activeRows, hasLiveSession, needsYou, waitsOnRow } from './needs-you.mjs';
const DAY = 24 * 60 * 60 * 1000;

export const STATE_ORDER = ['needs you', 'in flight', 'stuck', 'unparsed', 'unknown', 'idle', 'replaced', 'done'];
// A row in one of these says work was delivered.
const STARTED = new Set(['merged', 'done', 'integrated']);

// The latest change to its files, its pull requests or its sessions.
export function lastChange(roadmap) {
  const pulls = [...roadmap.tasks.flatMap((t) => t.pulls ?? []), ...(roadmap.releasePulls ?? [])];
  const times = [...pulls.map((p) => p.updatedAt), ...(roadmap.sessions ?? []).map((s) => s.lastEvent)];
  return Math.max(roadmap.mtime, ...roadmap.tasks.map((t) => t.file_mtime ?? 0), ...times.map((t) => Date.parse(t) || 0));
}

export function roadmapState(roadmap, { now, staleDays }) {
  // First: a retired roadmap whose table no longer reads is not worth reporting.
  if (roadmap.replaced) return 'replaced';
  if (roadmap.error) return 'unparsed';
  if (needsYou(roadmap).length) return 'needs you';
  const open = activeRows(roadmap);
  if (!open.length) return 'done';
  // A row whose pull request is merged was worked on and is not being worked on, whatever it reads: it is neither
  // waiting to start nor in progress.
  const openPull = (task) => (task.pulls ?? []).some((pull) => pull.state === 'OPEN');
  const delivered = (task) => conflictOf(task) === 'merged' && !openPull(task) && !hasLiveSession(roadmap, task);
  // A row blocked on another row has not started either.
  const waiting = open.every((task) => !delivered(task) && (task.status === 'todo' || waitsOnRow(roadmap, task)));
  // A plan never started is not stuck, however old it is.
  if (waiting && !roadmap.tasks.some((task) => STARTED.has(task.status) || delivered(task))) return 'idle';
  if (now - lastChange(roadmap) >= staleDays * DAY) return 'stuck';
  const working = (roadmap.sessions ?? []).some((session) => session.state === 'working');
  if (working || open.some((task) => task.status === 'in progress' && !delivered(task))) return 'in flight';
  if (waiting) return 'idle';
  // Rows in any other status (integrated, ready) say nothing about what is running.
  return 'unknown';
}

// Why a stuck roadmap does not move, in numbers.
export function quietOf(roadmap, now) {
  const running = roadmap.tasks.filter((task) => task.status === 'in progress' && conflictOf(task) !== 'merged');
  return {
    days: Math.floor((now - lastChange(roadmap)) / DAY),
    inProgress: running.length,
    withoutPull: running.filter((task) => !(task.pulls ?? []).some((pull) => pull.state === 'OPEN')).length,
    withoutSession: running.filter((task) => !hasLiveSession(roadmap, task)).length,
  };
}

export const hiddenAsOld = (roadmap, { now, doneHiddenDays }) =>
  roadmap.state === 'done' && now - lastChange(roadmap) > doneHiddenDays * DAY;
