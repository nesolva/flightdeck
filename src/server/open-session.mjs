// Which session can be opened in the Claude app, and the one call that asks for it. The link is built here, from an id
// read from the app's records and checked again: nothing a request carries goes into it. The link is not a documented
// API of the app.
import { run } from '../collect/run.mjs';
import { DESKTOP_ID } from '../index/desktop.mjs';

export const canOpen = (session) => session?.tool === 'claude' && DESKTOP_ID.test(session.desktopId ?? '');

// The session a task opens, or null. Only one surely linked to it: a live one first (they come most urgent first),
// else the one that ended last. Archived ones are not among a roadmap's sessions.
export function taskSession(roadmap, task) {
  const mine = (roadmap.sessions ?? []).filter((s) => s.task?.ord === task.ord && !s.probably && canOpen(s));
  return mine.find((s) => s.state !== 'ended') ??
    mine.sort((a, b) => String(b.since).localeCompare(String(a.since)))[0] ?? null;
}

// Resolves to the exit code, null when there was none. `open` echoes the link when it fails, so its output is not read.
export async function openInApp(session, runner = run) {
  if (!canOpen(session)) throw new TypeError('not a session that can be opened');
  const { code } = await runner('/usr/bin/open', [`claude://claude.ai/epitaxy/${session.desktopId}`]);
  return code;
}
