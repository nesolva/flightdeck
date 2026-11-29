// Sessions whose task was closed (T-08). Flightdeck cannot archive them in the apps (recon Q3), so it hides them,
// until they get an event after `closed_at`. Like snoozes, these rows cannot be rebuilt by a reindex.
export default `
CREATE TABLE closed_sessions (
  tool TEXT NOT NULL,
  session_id TEXT NOT NULL,
  label TEXT NOT NULL,
  closed_at TEXT NOT NULL,
  PRIMARY KEY (tool, session_id)
);
`;
