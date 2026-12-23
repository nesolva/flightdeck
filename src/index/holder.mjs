// Whether the session that has a task may still be on it, from the hooks' files.
import { readSessionFiles } from '../hooks/session-files.mjs';

const DAY = 24 * 60 * 60 * 1000;
// With no hooks nothing says a session is alive: one that wrote this recently is taken as such.
const RECENT_MS = 30 * 60 * 1000;

// Returns held(task), for a task as `readPlan` gives it.
export function holder(home, config, now) {
  const sessions = readSessionFiles(home);
  return (task) => {
    const found = sessions.find((each) => each.tool === task.tool && each.sessionId === task.session_id);
    if (!found) return now - task.updated < RECENT_MS;
    return found.state !== 'ended' && now - (Date.parse(found.lastEvent) || 0) < config.staleDays * DAY;
  };
}
