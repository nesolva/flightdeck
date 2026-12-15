// Roadmaps the user dropped: retired in Flightdeck only, as if their own Status line said superseded. The project's
// files are never touched, so a plan that cannot be edited or pushed can still be retired.

export const listDrops = (db) => db.prepare('SELECT * FROM drops ORDER BY created, path').all();

// Dropping again replaces the reason and the date.
export function addDrop(db, { path, ref, reason = null }, now) {
  db.prepare('INSERT OR REPLACE INTO drops (path, ref, reason, created) VALUES (?, ?, ?, ?)').run(path, ref, reason, now);
}

export const removeDrop = (db, path) => db.prepare('DELETE FROM drops WHERE path = ?').run(path).changes > 0;

// `{ reason, at }` of the drop of the roadmap at `path`, from `listDrops`, or null.
export function droppedOf(drops, path) {
  const drop = drops.find((each) => each.path === path);
  return drop ? { reason: drop.reason, at: new Date(drop.created).toISOString() } : null;
}
