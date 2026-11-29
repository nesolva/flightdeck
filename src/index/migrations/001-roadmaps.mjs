export default `
CREATE TABLE repos (
  path TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  identity TEXT NOT NULL,
  origin TEXT,
  main INTEGER NOT NULL,
  root TEXT NOT NULL,
  project TEXT,
  source TEXT
);
CREATE TABLE roadmaps (
  path TEXT PRIMARY KEY,
  dir TEXT NOT NULL,
  slug TEXT NOT NULL,
  repo TEXT NOT NULL,
  repo_path TEXT,
  identity TEXT,
  project TEXT,
  title TEXT,
  goal TEXT,
  plan TEXT,
  plan_path TEXT,
  error TEXT,
  questions TEXT NOT NULL,
  releases TEXT NOT NULL,
  phases TEXT NOT NULL,
  mtime REAL NOT NULL,
  parser INTEGER NOT NULL,
  duplicate_of TEXT
);
CREATE TABLE tasks (
  roadmap TEXT NOT NULL REFERENCES roadmaps(path) ON DELETE CASCADE,
  ord INTEGER NOT NULL,
  tid TEXT,
  title TEXT NOT NULL,
  link TEXT,
  repo TEXT,
  depends TEXT,
  status TEXT NOT NULL,
  raw_status TEXT,
  prs TEXT NOT NULL,
  note TEXT,
  phase TEXT,
  file TEXT,
  file_mtime REAL,
  detail TEXT,
  PRIMARY KEY (roadmap, ord)
);
CREATE INDEX tasks_tid ON tasks(tid);
`;
