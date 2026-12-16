// Roadmaps the user retired from Flightdeck (`fdeck drop`), whatever their own files say. Keyed by the roadmap's path
// with no reference to `roadmaps`: a reindex deletes and re-adds those rows, and a drop cannot be rebuilt.
export default `
CREATE TABLE drops (
  path TEXT PRIMARY KEY,
  ref TEXT NOT NULL,
  reason TEXT,
  created INTEGER NOT NULL
);
`;
