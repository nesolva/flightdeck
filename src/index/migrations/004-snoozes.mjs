// What the user set aside or pinned, and which waits were already notified. Keys are text built from paths, task ids
// and session ids, with no references to other tables: a reindex and each read of the sessions delete and re-add
// those rows. Snoozes and pins cannot be rebuilt, so nothing but the user (or a wake) deletes them.
export default `
CREATE TABLE snoozes (
  key TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  target TEXT NOT NULL,
  mode TEXT NOT NULL,
  until INTEGER,
  fingerprint TEXT,
  created INTEGER NOT NULL
);
CREATE TABLE pins (
  key TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  target TEXT NOT NULL,
  created INTEGER NOT NULL
);
CREATE TABLE notifications (
  key TEXT PRIMARY KEY,
  mark TEXT NOT NULL,
  since INTEGER NOT NULL,
  notified_at INTEGER,
  seen_at INTEGER NOT NULL
);
`;
