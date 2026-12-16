// The autopilot's two tables. The INSERT into `pilot_runs` is the lock: two partial unique indexes allow one active
// run per step of a roadmap and one per task, so a second `claim` for the same key finds the key held and gets null.
// Nothing here starts or stops a session: the caller claims first and starts after.
import { randomBytes } from 'node:crypto';

export const ACTIVE = ['claimed', 'running', 'resuming', 'asking', 'asleep', 'handed'];
export const ENDED = ['ended', 'failed', 'stopped'];
const MARKS = ['bg_id', 'session_id', 'worktree'];

const isHeld = (error) => error?.code === 'ERR_SQLITE_ERROR' && /UNIQUE constraint failed/.test(error.message ?? '');

const marks = (active = ACTIVE) => active.map((state) => `'${state}'`).join(', ');

function shape(row) {
  return row ? { ...row } : null;
}

// Reserves a step (`kind: 'step'`, one per roadmap `path`) or a task (`kind: 'worker'`, one per `path` and `task`).
// Returns the new row, in state `claimed`, or null when the key is already held. Any other error is thrown.
export function claim(db, { path, kind, step = null, task = null, attempt = 1 }, now) {
  if (kind !== 'step' && kind !== 'worker') throw new TypeError(`kind is step or worker, not ${kind}`);
  const id = randomBytes(4).toString('hex');
  try {
    db.prepare(
      `INSERT INTO pilot_runs (id, path, kind, step, task, state, attempt, started_at, version)
       VALUES (?, ?, ?, ?, ?, 'claimed', ?, ?, 0)`,
    ).run(id, path, kind, step, task, attempt, now);
  } catch (error) {
    if (isHeld(error)) return null;
    throw error;
  }
  return getRun(db, id);
}

export const getRun = (db, id) => shape(db.prepare('SELECT * FROM pilot_runs WHERE id = ?').get(id));

// The runs holding a key, oldest first; with `path`, only that roadmap's.
export function activeRuns(db, path = null) {
  const where = path === null ? '' : 'AND path = ?';
  const sql = `SELECT * FROM pilot_runs WHERE state IN (${marks()}) ${where} ORDER BY started_at, id`;
  return (path === null ? db.prepare(sql).all() : db.prepare(sql).all(path)).map(shape);
}

// Records what the start returned (`bg_id`, `session_id`, `worktree`) and, with `state`, moves the run, as long as
// it is still active and, when `version` is given, still at that version. Returns whether it changed the row, so
// an actor that lost the race sees false and does nothing.
export function attach(db, id, { state, version, ...fields }) {
  const sets = [];
  const values = [];
  for (const mark of MARKS) {
    const key = mark.replace(/_(\w)/g, (_, letter) => letter.toUpperCase());
    if (fields[key] !== undefined) {
      sets.push(`${mark} = ?`);
      values.push(fields[key]);
    }
  }
  if (state !== undefined) {
    if (!ACTIVE.includes(state)) throw new TypeError(`attach moves a run to an active state, not ${state}: use finish`);
    sets.push('state = ?');
    values.push(state);
  }
  if (!sets.length) throw new TypeError('attach needs something to record');
  const guard = version === undefined ? '' : 'AND version = ?';
  const result = db.prepare(
    `UPDATE pilot_runs SET ${sets.join(', ')}, version = version + 1 WHERE id = ? AND state IN (${marks()}) ${guard}`,
  ).run(...values, id, ...(version === undefined ? [] : [version]));
  return result.changes > 0;
}

// Releases the key: the run ends as `ended`, `failed` or `stopped`, with a short reason that is never text from a
// session. Only an active run finishes, once. Returns whether it did.
export function finish(db, id, { state = 'ended', reason = null, version }, now) {
  if (!ENDED.includes(state)) throw new TypeError(`finish ends a run as ${ENDED.join(', ')}, not ${state}`);
  const guard = version === undefined ? '' : 'AND version = ?';
  return db.prepare(
    `UPDATE pilot_runs SET state = ?, reason = ?, ended_at = ?, version = version + 1
     WHERE id = ? AND state IN (${marks()}) ${guard}`,
  ).run(state, reason, now, id, ...(version === undefined ? [] : [version])).changes > 0;
}

// ---- which roadmaps the user switched on ----

export function setEnabled(db, path, enabled, now) {
  db.prepare(
    `INSERT INTO pilot_roadmaps (path, enabled, changed_at) VALUES (?, ?, ?)
     ON CONFLICT (path) DO UPDATE SET enabled = excluded.enabled, changed_at = excluded.changed_at`,
  ).run(path, enabled ? 1 : 0, now);
}

export const enabledRoadmaps = (db) =>
  db.prepare('SELECT path FROM pilot_roadmaps WHERE enabled = 1 ORDER BY path').all().map((row) => row.path);
