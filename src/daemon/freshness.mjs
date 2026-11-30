// What changes what the app shows without a session file or a roadmap to watch, so the menu bar and the app would
// otherwise wait for the next tick.
import fs from 'node:fs';
import { parseRecord } from '../index/desktop.mjs';
import { approvalCleared } from '../index/sessions.mjs';

// True when, since the last call: another process committed to the index (the CLI's snoozes, a reindex, a close),
// a timed snooze reached its time, or an approval was given, which only a transcript's mtime tells. Cheap enough to
// call every second. `data_version` does not move for this connection's own commits, so a rebuild cannot set off
// the next one. The first call only takes the baseline.
export function createProbe({ db, now = Date.now }) {
  const version = db.prepare('PRAGMA data_version');
  const due = db.prepare('SELECT 1 FROM snoozes WHERE until <= ? LIMIT 1');
  const pending = db.prepare('SELECT tool, session_id, since, pending, transcript_path FROM sessions WHERE pending = 1');
  let last = null;
  return () => {
    const stamp = JSON.stringify([
      version.get().data_version,
      Boolean(due.get(now())),
      pending.all().filter((row) => approvalCleared(row)).map((row) => `${row.tool}:${row.session_id}`),
    ]);
    const changed = last !== null && stamp !== last;
    last = stamp;
    return changed;
  };
}

// Whether a desktop record now says something else than the index holds, about what Flightdeck reads from it. The
// app rewrites a session's record all through its turn, mostly for things nothing here shows.
// Records are read only when a claude session is indexed, so without one nothing shows them.
export function recordChanged(db, file) {
  if (!db.prepare("SELECT 1 FROM sessions WHERE tool = 'claude' LIMIT 1").get()) return false;
  const held = db.prepare('SELECT title, needs_user, archived FROM desktop_records WHERE path = ?').get(file);
  let source;
  try {
    source = fs.readFileSync(file, 'utf8');
  } catch {
    return Boolean(held);
  }
  const record = parseRecord(source);
  return !held || held.title !== record.title ||
    held.needs_user !== Number(record.needsUser) || held.archived !== Number(record.archived);
}
