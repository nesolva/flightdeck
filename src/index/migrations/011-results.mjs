// What a task or a roadmap is producing, as files to look at: a copy of each version is kept in `results/`, named by
// `id`. `roadmap` is the roadmap's path or an own roadmap's name, so both kinds can have them. `url` for a link.
export default `
CREATE TABLE results (
  id TEXT PRIMARY KEY,
  roadmap TEXT NOT NULL,
  tid TEXT,
  name TEXT NOT NULL,
  ext TEXT,
  kind TEXT NOT NULL,
  bytes INTEGER,
  preview TEXT,
  url TEXT,
  note TEXT,
  tool TEXT,
  session_id TEXT,
  at INTEGER NOT NULL
);
CREATE INDEX results_roadmap ON results(roadmap, tid, name, at);
`;
