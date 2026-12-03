// Roadmap states. Computed when read, since `stuck` depends on the current time.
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
  // A row blocked on another row has not started either.
  const waiting = open.every((task) => task.status === 'todo' || waitsOnRow(roadmap, task));
  // A plan never started is not stuck, however old it is.
  if (waiting && !roadmap.tasks.some((task) => STARTED.has(task.status))) return 'idle';
  if (now - lastChange(roadmap) >= staleDays * DAY) return 'stuck';
  const working = (roadmap.sessions ?? []).some((session) => session.state === 'working');
  if (working || open.some((task) => task.status === 'in progress')) return 'in flight';
  if (waiting) return 'idle';
  // Rows in any other status (integrated, ready) say nothing about what is running.
  return 'unknown';
}

// Why a stuck roadmap does not move, in numbers.
export function quietOf(roadmap, now) {
  const running = roadmap.tasks.filter((task) => task.status === 'in progress');
  return {
    days: Math.floor((now - lastChange(roadmap)) / DAY),
    inProgress: running.length,
    withoutPull: running.filter((task) => !(task.pulls ?? []).some((pull) => pull.state === 'OPEN')).length,
    withoutSession: running.filter((task) => !hasLiveSession(roadmap, task)).length,
  };
}

export const hiddenAsOld = (roadmap, { now, doneHiddenDays }) =>
  roadmap.state === 'done' && now - lastChange(roadmap) > doneHiddenDays * DAY;
