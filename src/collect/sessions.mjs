// The one place session data enters the collectors. Sessions, their tables and migration 002 are T-03's, so on
// this branch there are none. Joined with T-03, the body is `loadSessions(db, config, options)` from
// `src/index/sessions.mjs`. What is read from a session: tool, state, reason, lastEvent, cwd, branch, repo,
// project, title, roadmap ({ path }), task ({ ord, tid }) and probably.
export async function currentSessions(db, config, options) {
  return [];
}
