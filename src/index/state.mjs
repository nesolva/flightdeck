// Roadmap states. Computed when read, since `stuck` depends on the current time.
import { needsYou, waitsOnRow } from './needs-you.mjs';
import { CLOSED } from './parse.mjs';
const DAY = 24 * 60 * 60 * 1000;

export const STATE_ORDER = ['needs you', 'stuck', 'in flight', 'unparsed', 'unknown', 'idle', 'replaced', 'done'];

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
  const open = roadmap.tasks.filter((task) => !CLOSED.has(task.status));
  if (!open.length) return 'done';
  if (now - lastChange(roadmap) >= staleDays * DAY) return 'stuck';
  const working = (roadmap.sessions ?? []).some((session) => session.state === 'working');
  if (working || open.some((task) => task.status === 'in progress')) return 'in flight';
  // A row blocked on another row has not started either.
  if (open.every((task) => task.status === 'todo' || waitsOnRow(roadmap, task))) return 'idle';
  // Rows in any other status (integrated, ready, deferred) say nothing about what is running.
  return 'unknown';
}

export const hiddenAsOld = (roadmap, { now, doneHiddenDays }) =>
  roadmap.state === 'done' && now - lastChange(roadmap) > doneHiddenDays * DAY;
