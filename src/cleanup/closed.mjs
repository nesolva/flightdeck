// Sessions hidden because their task was closed. A session that gets an event after it was closed is back.
import path from 'node:path';

export function closeSession(db, { tool, sessionId }, label, at) {
  db.prepare('INSERT OR REPLACE INTO closed_sessions (tool, session_id, label, closed_at) VALUES (?, ?, ?, ?)')
    .run(tool, sessionId, label, new Date(at).toISOString());
}

// Whether a session row (`tool`, `session_id`, `last_event`, `state`) is hidden by a close. Only a session that came
// back to life after it is back: one that merely ended later stays closed.
export function closedLookup(db) {
  const rows = db.prepare('SELECT tool, session_id, closed_at FROM closed_sessions').all();
  const at = new Map(rows.map((row) => [`${row.tool}\0${row.session_id}`, row.closed_at]));
  return (row) => {
    const closedAt = at.get(`${row.tool}\0${row.session_id}`);
    return closedAt !== undefined && (String(row.last_event ?? '') <= closedAt || row.state === 'ended');
  };
}

// Closed Claude sessions that the desktop app has not archived, for an agent to archive with its own tool.
// `desktopId` is the app's `local_…` id when its record was seen.
export function closedUnarchived(db) {
  const hidden = closedLookup(db);
  const record = db.prepare('SELECT path, archived, title FROM desktop_records WHERE cli_id = ? ORDER BY mtime DESC LIMIT 1');
  const session = db.prepare('SELECT last_event, state, cwd, title FROM sessions WHERE tool = ? AND session_id = ?');
  return db.prepare("SELECT * FROM closed_sessions WHERE tool = 'claude' ORDER BY closed_at DESC").all().flatMap((row) => {
    const live = session.get(row.tool, row.session_id);
    if (live && !hidden({ ...row, last_event: live.last_event, state: live.state })) return [];
    const desktop = record.get(row.session_id);
    if (desktop?.archived) return [];
    return [{
      tool: row.tool,
      sessionId: row.session_id,
      desktopId: desktop ? path.basename(desktop.path, '.json') : null,
      title: desktop?.title ?? live?.title ?? null,
      cwd: live?.cwd ?? null,
      task: row.label,
      closedAt: row.closed_at,
    }];
  });
}
