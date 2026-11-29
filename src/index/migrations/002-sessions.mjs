export default `
CREATE TABLE sessions (
  tool TEXT NOT NULL,
  session_id TEXT NOT NULL,
  state TEXT NOT NULL,
  reason TEXT,
  pending INTEGER NOT NULL,
  asked_flag INTEGER NOT NULL,
  since TEXT,
  last_event TEXT,
  cwd TEXT,
  title TEXT,
  transcript_path TEXT,
  branch TEXT,
  repo_root TEXT,
  PRIMARY KEY (tool, session_id)
);
CREATE TABLE desktop_records (
  path TEXT PRIMARY KEY,
  mtime REAL NOT NULL,
  cli_id TEXT,
  title TEXT,
  needs_user INTEGER NOT NULL,
  archived INTEGER NOT NULL,
  cwd TEXT,
  added TEXT NOT NULL
);
CREATE INDEX desktop_records_cli ON desktop_records(cli_id);
`;
