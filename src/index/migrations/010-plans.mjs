// Flightdeck's own roadmaps, made with `fdeck plan`, their log, the runs autopilot made of them, and the views the user
// saved. None of it comes from a file, so a reindex neither reads nor touches it and nothing can rebuild it.
export default `
CREATE TABLE plans (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL,
  title TEXT NOT NULL,
  goal TEXT,
  folder TEXT NOT NULL,
  repo TEXT NOT NULL,
  identity TEXT,
  autopilot INTEGER NOT NULL DEFAULT 0,
  branch TEXT,
  worktree TEXT,
  created INTEGER NOT NULL,
  updated INTEGER NOT NULL
);
CREATE UNIQUE INDEX plans_slug ON plans(repo, slug);
CREATE TABLE plan_tasks (
  plan TEXT NOT NULL REFERENCES plans(id) ON DELETE CASCADE,
  ord INTEGER NOT NULL,
  tid TEXT NOT NULL,
  title TEXT NOT NULL,
  detail TEXT,
  phase TEXT,
  depends TEXT NOT NULL DEFAULT '[]',
  criteria TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'todo',
  note TEXT,
  question TEXT,
  answer TEXT,
  result TEXT,
  prs TEXT NOT NULL DEFAULT '[]',
  tool TEXT,
  session_id TEXT,
  started INTEGER,
  finished INTEGER,
  updated INTEGER NOT NULL,
  PRIMARY KEY (plan, tid)
);
CREATE INDEX plan_tasks_session ON plan_tasks(tool, session_id);
CREATE TABLE plan_events (
  id INTEGER PRIMARY KEY,
  plan TEXT NOT NULL REFERENCES plans(id) ON DELETE CASCADE,
  tid TEXT,
  at INTEGER NOT NULL,
  kind TEXT NOT NULL,
  actor TEXT NOT NULL,
  text TEXT
);
CREATE INDEX plan_events_plan ON plan_events(plan, id);
CREATE TABLE plan_runs (
  id TEXT PRIMARY KEY,
  plan TEXT NOT NULL REFERENCES plans(id) ON DELETE CASCADE,
  tid TEXT NOT NULL,
  session_id TEXT NOT NULL,
  pid INTEGER,
  state TEXT NOT NULL,
  started INTEGER NOT NULL,
  ended INTEGER,
  cost REAL,
  turns INTEGER,
  error TEXT
);
CREATE INDEX plan_runs_plan ON plan_runs(plan, started);
CREATE TABLE views (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  spec TEXT NOT NULL,
  ord INTEGER NOT NULL,
  updated INTEGER NOT NULL
);
`;
