import { stateLabel } from '../index/sessions.mjs';

export function age(since, now) {
  const minutes = Math.floor(Math.max(0, now - Date.parse(since)) / 60000);
  if (Number.isNaN(minutes)) return '?';
  if (minutes < 1) return '<1m';
  if (minutes < 60) return `${minutes}m`;
  return minutes < 48 * 60 ? `${Math.floor(minutes / 60)}h` : `${Math.floor(minutes / 1440)}d`;
}

export const stateAndAge = (session, now) => `${stateLabel(session).padEnd(13)}  ${age(session.since, now).padStart(3)}  ${session.tool}`;

export function sessionObject({ roadmap, task, ...session }) {
  return { type: 'session', ...session, roadmap: roadmap?.ref ?? null, task: task?.tid ?? null };
}
