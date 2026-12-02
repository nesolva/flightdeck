import { stateLabel } from '../index/sessions.mjs';

export function age(since, now) {
  const minutes = Math.floor(Math.max(0, now - Date.parse(since)) / 60000);
  if (Number.isNaN(minutes)) return '?';
  if (minutes < 1) return '<1m';
  if (minutes < 60) return `${minutes}m`;
  return minutes < 48 * 60 ? `${Math.floor(minutes / 60)}h` : `${Math.floor(minutes / 1440)}d`;
}

// Enough of a session id to snooze or pin it by.
export const shortId = (sessionId) => String(sessionId ?? '').slice(0, 8);

export const stateAndAge = (session, now) => `${stateLabel(session).padEnd(13)}  ${age(session.since, now).padStart(3)}  ${session.tool}`;

// `identity` can be a local path, `desktopId` is the Claude app's own, `pending` is for the server's questions, and the
// pull request object is gh's: only its number goes out.
export function sessionObject({ roadmap, task, identity, pull, desktopId, pending, ...session }) {
  return { type: 'session', ...session, roadmap: roadmap?.ref ?? null, task: task?.tid ?? null, pr: pull?.number ?? null };
}
