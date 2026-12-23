// Snoozes and pins. A target is { kind: 'roadmap', path }, { kind: 'task', path, tid } or
// { kind: 'session', tool, sessionId }.
import fs from 'node:fs';
import { needsYou, sessionNeed } from './needs-you.mjs';
import { transaction } from './db.mjs';

export const MODES = ['1h', 'tomorrow', 'monday', 'change'];
const HOUR = 60 * 60 * 1000;

// When a timed snooze wakes, or null for `change`. 9:00 is local time, whatever the clocks did in between.
export function wakeAt(mode, now) {
  if (mode === '1h') return now + HOUR;
  if (mode === 'change') return null;
  const today = new Date(now);
  // `monday` is the next one: a week away when today is Monday.
  const days = mode === 'tomorrow' ? 1 : (8 - today.getDay()) % 7 || 7;
  return new Date(today.getFullYear(), today.getMonth(), today.getDate() + days, 9).getTime();
}

export function targetKey(target) {
  if (target.kind === 'session') return `session:${target.tool}:${target.sessionId}`;
  return target.kind === 'task' ? `task:${target.path}:${target.tid}` : `roadmap:${target.path}`;
}

const read = (db, table) =>
  db.prepare(`SELECT * FROM ${table} ORDER BY created, key`).all()
    .map((row) => ({ ...row, target: JSON.parse(row.target) }));

export const listSnoozes = (db) =>
  read(db, 'snoozes').map((row) => ({ ...row, fingerprint: row.fingerprint ? JSON.parse(row.fingerprint) : null }));

export const listPins = (db) => read(db, 'pins');

export function addSnooze(db, { target, label, mode, fingerprint = null }, now) {
  const until = wakeAt(mode, now);
  db.prepare(
    `INSERT OR REPLACE INTO snoozes (key, label, target, mode, until, fingerprint, created) VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(targetKey(target), label, JSON.stringify(target), mode, until,
    fingerprint ? JSON.stringify(fingerprint) : null, now);
  return until;
}

export function addPin(db, { target, label }, now) {
  db.prepare('INSERT OR REPLACE INTO pins (key, label, target, created) VALUES (?, ?, ?, ?)')
    .run(targetKey(target), label, JSON.stringify(target), now);
}

export const removeSnooze = (db, key) => db.prepare('DELETE FROM snoozes WHERE key = ?').run(key).changes > 0;
export const removePin = (db, key) => db.prepare('DELETE FROM pins WHERE key = ?').run(key).changes > 0;

// The roadmap as it would read with nothing snoozed.
export const unsnoozed = (roadmap) => ({
  ...roadmap,
  snoozed: undefined,
  sessions: (roadmap.sessions ?? []).map((session) => ({ ...session, snoozed: false })),
});

// What a target refers to among what was just read: { roadmap, task? } or { session }, or null.
export function findTarget(target, { roadmaps, sessions }) {
  if (target.kind === 'session') {
    const session = sessions.find((s) => s.tool === target.tool && s.sessionId === target.sessionId);
    return session ? { session } : null;
  }
  const roadmap = roadmaps.find((r) => r.path === target.path);
  if (!roadmap) return null;
  if (target.kind === 'roadmap') return { roadmap };
  const task = roadmap.tasks.find((t) => t.tid === target.tid);
  return task ? { roadmap, task } : null;
}

// Read from disk, so a change counts before anything reindexes it.
function modifiedAt(file) {
  try {
    return file ? fs.statSync(file).mtimeMs : null;
  } catch {
    return null;
  }
}

const sorted = (list) => list.map((item) => JSON.stringify(item)).sort();

const asking = (sessions) =>
  sorted(sessions.filter(sessionNeed).map((s) => [s.tool, s.sessionId, sessionNeed(s), s.since]));

// Raw facts only. The roadmap's card state is left out: snoozing changes it. `gh` and `local` are null while that
// tool cannot be read, so that losing it never looks like a change.
export function fingerprint(target, data) {
  const found = findTarget(target, data);
  if (!found) return null;
  if (found.session) {
    const { state, reason, since } = found.session;
    return { file: null, state: JSON.stringify([state, reason === 'asked', since]), gh: null, local: null };
  }
  const { roadmap, task } = found;
  const sessions = (roadmap.sessions ?? []).filter((s) => !task || s.task?.ord === task.ord);
  const pulls = task ? (task.pulls ?? []) : [...roadmap.tasks.flatMap((t) => t.pulls ?? []), ...(roadmap.releasePulls ?? [])];
  // Whether a pull request is ready is read from gh alone here: localci is the `local` part, and losing it is no change.
  const withoutLocal = (list) => list.map(({ localFailing, ...pull }) => pull);
  const ghOnly = {
    ...unsnoozed(roadmap),
    tasks: roadmap.tasks.map((t) => ({ ...t, pulls: withoutLocal(t.pulls ?? []) })),
    releasePulls: withoutLocal(roadmap.releasePulls ?? []),
  };
  const ready = needsYou(ghOnly)
    .filter((item) => item.kind === 'ready' && (!task || item.id === task.tid))
    .map((item) => item.id);
  const facts = (pick) => [...new Set(sorted(pulls.map((p) => [p.repo, p.number, ...pick(p)])))];
  return {
    file: roadmap.own ? null : modifiedAt(task ? task.file : roadmap.path),
    state: JSON.stringify(task
      ? [task.raw_status, asking(sessions), ...(task.question ? [task.question, task.answer] : [])]
      : [roadmap.tasks.map((t) => [t.tid, t.raw_status]), roadmap.questions, asking(sessions)]),
    gh: roadmap.ghKnown
      ? JSON.stringify([facts((p) => [p.state, p.reviewDecision ?? '', [...(p.checks?.failing ?? [])].sort()]), ready])
      : null,
    local: roadmap.localKnown ? JSON.stringify(facts((p) => [[...(p.localFailing ?? [])].sort()])) : null,
  };
}

// A tool that could not be read when the snooze was set gives its first reading as the baseline.
export function compare(stored, current) {
  let woke = stored.file !== current.file || stored.state !== current.state;
  const next = { ...current };
  for (const part of ['gh', 'local']) {
    if (current[part] === null) next[part] = stored[part];
    else if (stored[part] !== null && stored[part] !== current[part]) woke = true;
  }
  return { woke, next };
}

// Deletes the snoozes that woke, then marks what the others cover: `roadmap.snoozed` and `session.snoozed`. A woken
// snooze is gone, so a state that flips back does not hide the item again. A target that was not read (outside
// `--root`, or gone) keeps its snooze.
export function applySnoozes(db, data, now) {
  const active = [];
  const ended = [];
  const adopted = [];
  for (const snooze of listSnoozes(db)) {
    if (snooze.until !== null && now >= snooze.until) {
      ended.push(snooze);
      continue;
    }
    if (snooze.mode === 'change') {
      const current = fingerprint(snooze.target, data);
      if (current) {
        const { woke, next } = compare(snooze.fingerprint, current);
        if (woke) {
          ended.push(snooze);
          continue;
        }
        if (JSON.stringify(next) !== JSON.stringify(snooze.fingerprint)) adopted.push({ key: snooze.key, next });
      }
    }
    active.push(snooze);
  }
  if (ended.length || adopted.length) {
    transaction(db, () => {
      // By creation time too: a snooze set again since it was read is not this one.
      const drop = db.prepare('DELETE FROM snoozes WHERE key = ? AND created = ?');
      ended.forEach((snooze) => drop.run(snooze.key, snooze.created));
      const keep = db.prepare('UPDATE snoozes SET fingerprint = ? WHERE key = ?');
      adopted.forEach(({ key, next }) => keep.run(JSON.stringify(next), key));
    });
  }

  const keys = new Set(active.map((snooze) => snooze.key));
  const has = (target) => keys.has(targetKey(target));
  for (const roadmap of data.roadmaps) {
    roadmap.snoozed = {
      all: has({ kind: 'roadmap', path: roadmap.path }),
      tasks: new Set(roadmap.tasks.filter((t) => has({ kind: 'task', path: roadmap.path, tid: t.tid })).map((t) => t.tid)),
    };
  }
  // The same objects are in `roadmap.sessions`.
  for (const session of data.sessions) {
    const path = session.roadmap?.path;
    session.snoozed =
      has({ kind: 'session', tool: session.tool, sessionId: session.sessionId }) ||
      Boolean(path && (has({ kind: 'roadmap', path }) || (session.task && has({ kind: 'task', path, tid: session.task.tid }))));
  }
  return active;
}

// The focus filter: whether a needs-you item of the roadmap at `path` is covered by a pin.
export const isPinned = (pins, item, path) =>
  pins.some(({ target }) =>
    target.kind === 'session'
      ? item.sessionId === target.sessionId && item.tool === target.tool
      : path === target.path && (target.kind === 'roadmap' || item.id === target.tid));
