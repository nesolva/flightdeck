// Sessions hidden because their task was closed, and those that are finished though nobody closed them. A session
// that gets an event after it was closed is back.
import fs from 'node:fs';
import path from 'node:path';
import { repoResolver } from '../index/claude-projects.mjs';
import { desktopId } from '../index/desktop.mjs';
import { listPins, listSnoozes } from '../index/snoozes.mjs';
import { finishedSessions } from './finished.mjs';
import { isDirty } from './guards.mjs';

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

// A worktree that is gone has nothing left to lose. One that cannot be looked at, or a folder git cannot read the
// status of, counts as changed.
async function changedWorktree(cwd, env) {
  if (!cwd) return true;
  try {
    fs.statSync(cwd);
  } catch (error) {
    return error.code !== 'ENOENT';
  }
  return isDirty(cwd, env);
}

// The finished Claude sessions the app still shows, in the shape of `closedUnarchived`. `sessions` are those of the
// board and `roadmaps` all of the index, both as the collectors leave them. Only a session with a desktop record and
// a state from the hooks can be listed.
export async function finishedUnarchived(db, { sessions, roadmaps, env, now }) {
  const resolve = repoResolver(db.prepare('SELECT * FROM repos').all());
  const board = new Map(sessions.filter((s) => s.tool === 'claude').map((s) => [s.sessionId, s]));
  // Latest record first, so the first one of a session is the one that counts.
  const records = new Map();
  for (const record of db.prepare('SELECT * FROM desktop_records WHERE cli_id IS NOT NULL ORDER BY mtime DESC').all()) {
    if (!records.has(record.cli_id)) records.set(record.cli_id, record);
  }
  const known = [...records.values()].map((record) => {
    const live = record.archived ? undefined : board.get(record.cli_id);
    return {
      ...live,
      candidate: Boolean(live && desktopId(record)),
      sessionId: record.cli_id,
      desktopId: desktopId(record),
      title: record.title ?? live?.title ?? null,
      identity: live ? live.identity : (record.cwd ? resolve.holding(record.cwd)?.identity : null) ?? null,
      createdAt: record.created_at,
      prStates: record.pr_states ? JSON.parse(record.pr_states) : null,
    };
  });
  const statuses = new Map();
  const changed = (cwd) => {
    if (!statuses.has(cwd)) statuses.set(cwd, changedWorktree(cwd, env));
    return statuses.get(cwd);
  };
  const keys = new Set([...listSnoozes(db), ...listPins(db)].map((each) => each.key));
  const found = await finishedSessions({ sessions: known, roadmaps, keys, changed, now });
  return found.map(({ session, task, reason, certainty }) => ({
    tool: 'claude',
    sessionId: session.sessionId,
    desktopId: session.desktopId,
    title: session.title,
    cwd: session.cwd,
    task,
    closedAt: null,
    reason,
    certainty,
  }));
}
