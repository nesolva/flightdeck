// Roadmap states (conventions.md). Computed when read, since `stuck` depends on the current time.
import { needsYou } from './needs-you.mjs';

const CLOSED = new Set(['merged', 'dropped', 'cancelled']);
const DAY = 24 * 60 * 60 * 1000;

export const STATE_ORDER = ['needs you', 'stuck', 'in flight', 'unparsed', 'unknown', 'idle', 'done'];

export const lastChange = (roadmap) => Math.max(roadmap.mtime, ...roadmap.tasks.map((t) => t.file_mtime ?? 0));

export function roadmapState(roadmap, { now, staleDays }) {
  if (roadmap.error) return 'unparsed';
  if (needsYou(roadmap).length) return 'needs you';
  const open = roadmap.tasks.filter((task) => !CLOSED.has(task.status));
  if (!open.length) return 'done';
  if (now - lastChange(roadmap) >= staleDays * DAY) return 'stuck';
  if (open.some((task) => task.status === 'in progress')) return 'in flight';
  if (open.every((task) => task.status === 'todo')) return 'idle';
  // Anything else depends on pull requests and sessions, which are not collected yet.
  return 'unknown';
}

export const hiddenAsOld = (roadmap, { now, doneHiddenDays }) =>
  roadmap.state === 'done' && now - lastChange(roadmap) > doneHiddenDays * DAY;
