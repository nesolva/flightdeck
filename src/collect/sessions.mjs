// The one place session data enters the collectors. What is read from a session: tool, sessionId, state, reason,
// since, lastEvent, cwd, branch, repo, project, title, roadmap ({ path }), task ({ ord, tid }), probably, and
// identity with pull (the open pull request gh knows for it, or null). It links against the pull requests in the
// cache, so call it after they were fetched.
export { loadSessions as currentSessions } from '../index/sessions.mjs';
