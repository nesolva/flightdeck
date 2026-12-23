// The ids `snooze`, `unsnooze` and `pin` take: a roadmap or a task as `fdeck show` finds them, or a session id.
import path from 'node:path';
import { targetKey } from '../index/snoozes.mjs';
import { candidates, find } from './_find.mjs';
import { CliError } from './_output.mjs';
import { shortId } from './_sessions.mjs';

// A session id can be shortened to the part the lists show, and can name its tool: `claude:1a2b3c4d`.
const MIN_PREFIX = 6;

function sessionsNamed(sessions, query, { exact }) {
  const [, tool, id] = /^(?:(claude|codex|cursor):)?(.*)$/.exec(query);
  return sessions.filter(
    (s) => (!tool || s.tool === tool) && (exact ? s.sessionId === id : id.length >= MIN_PREFIX && s.sessionId.startsWith(id)),
  );
}

const sessionTarget = ({ tool, sessionId }) => ({
  target: { kind: 'session', tool, sessionId },
  label: `${tool}:${shortId(sessionId)}`,
});

// Returns { target, label }, or null after listing the candidates (exit 2).
export function resolveTarget(ctx, { roadmaps, sessions }, query, command) {
  let named = sessionsNamed(sessions, query, { exact: true });
  const found = named.length ? { matches: [] } : find(roadmaps, query, ctx.cwd);
  if (!named.length && !found.matches.length) named = sessionsNamed(sessions, query, { exact: false });
  if (named.length === 1) return sessionTarget(named[0]);
  if (named.length > 1) {
    ctx.print(`"${query}" matches ${named.length} sessions; give more of the id`);
    named.slice(0, 9).forEach((s) => ctx.print(`${s.tool}:${s.sessionId}`));
    return null;
  }
  if (!found.matches.length) throw new CliError(`no roadmap, task or session "${query}"`);
  if (found.matches.length > 1) {
    candidates(ctx, query, found, command);
    return null;
  }
  const [{ roadmap, task }] = found.matches;
  return task
    ? { target: { kind: 'task', path: roadmap.path, tid: task.tid }, label: `${roadmap.ref}:${task.tid}` }
    : { target: { kind: 'roadmap', path: roadmap.path }, label: roadmap.ref };
}

// The stored snooze or pin an id names. It matches what was stored first, so one whose target is gone can still be
// removed.
export function storedEntry(ctx, entries, index, query, command) {
  const [, tool, id] = /^(?:(claude|codex|cursor):)?(.*)$/.exec(query);
  let found = entries.filter(
    (e) => e.label === query || e.key === query || e.target.path === path.resolve(ctx.cwd, query) && e.target.kind === 'roadmap' ||
      (e.target.kind === 'session' && (!tool || e.target.tool === tool) && id.length >= MIN_PREFIX && e.target.sessionId.startsWith(id)),
  );
  if (!found.length) {
    let resolved = null;
    try {
      resolved = resolveTarget(ctx, index, query, command);
    } catch {
      return undefined;
    }
    if (!resolved) return null;
    found = entries.filter((e) => e.key === targetKey(resolved.target));
  }
  if (found.length > 1) {
    ctx.print(`"${query}" matches ${found.length}; pick one by its key`);
    found.slice(0, 9).forEach((e) => ctx.print(e.key));
    return null;
  }
  return found[0];
}
