// What the collectors got from other tools. `lease_until` lets one process fetch a row while the others wait or
// keep the old value. Nothing here refers to the session tables.
export default `
CREATE TABLE cache (
  key TEXT PRIMARY KEY,
  fetched_at INTEGER,
  value TEXT,
  error TEXT,
  lease_until INTEGER
);
`;
