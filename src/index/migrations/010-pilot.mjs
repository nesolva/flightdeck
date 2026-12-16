// What the autopilot has switched on and what it has started. Keyed by the roadmap's path with no reference to
// `roadmaps`: a reindex deletes and re-adds those rows, and a run cannot be rebuilt.
//
// The INSERT into `pilot_runs` is the lock. A step (or a worker) holds its key while its row is in one of the six
// active states; the two partial unique indexes make a second INSERT for the same key fail, so a claim is made first
// and the session started after. `version` moves on every change, so two actors that read one row cannot both act.
export default `
CREATE TABLE pilot_roadmaps (
  path TEXT PRIMARY KEY,
  enabled INTEGER NOT NULL DEFAULT 0,
  changed_at INTEGER NOT NULL
);
CREATE TABLE pilot_runs (
  id TEXT PRIMARY KEY,
  path TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('step', 'worker')),
  step TEXT,
  task TEXT,
  state TEXT NOT NULL CHECK (state IN ('claimed', 'running', 'resuming', 'asking', 'asleep', 'handed', 'ended', 'failed', 'stopped')),
  attempt INTEGER NOT NULL DEFAULT 1,
  bg_id TEXT,
  session_id TEXT,
  worktree TEXT,
  started_at INTEGER NOT NULL,
  ended_at INTEGER,
  reason TEXT,
  version INTEGER NOT NULL DEFAULT 0,
  CHECK (kind = 'step' OR task IS NOT NULL)
);
CREATE UNIQUE INDEX pilot_one_step ON pilot_runs (path)
  WHERE kind = 'step' AND state IN ('claimed', 'running', 'resuming', 'asking', 'asleep', 'handed');
CREATE UNIQUE INDEX pilot_one_worker ON pilot_runs (path, task)
  WHERE kind = 'worker' AND state IN ('claimed', 'running', 'resuming', 'asking', 'asleep', 'handed');
`;
