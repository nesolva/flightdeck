// Folds the hooks' session files into the index and reads them back as they are now. `silent`, a cleared
// approval, `asked` from the desktop record, `done`/`idle` and the task link depend on the moment, so they are
// worked out on each read and never stored.
import fs from 'node:fs';
import path from 'node:path';
import { gitHead } from '../hooks/git-head.mjs';
import { readSessionFiles } from '../hooks/session-files.mjs';
import { activityOf } from './activity.mjs';
import { transaction } from './db.mjs';
import { desktopDir, desktopId, syncDesktopRecords } from './desktop.mjs';
import { repoResolver } from './claude-projects.mjs';
import { readCheckout } from './git.mjs';
import { cachedOpenPulls } from '../collect/gh.mjs';
import { closedLookup } from '../cleanup/closed.mjs';
import { hasOpenPr, isShipStep, linkSession, openPull } from './link.mjs';
import { configProject } from './projects.mjs';
import { loadRoadmaps } from './query.mjs';

// A transcript this much newer than `since` means the turn moved on: the approval was given.
const RESUMED_AFTER_MS = 5000;
const DAY = 24 * 60 * 60 * 1000;

const ORDER = ['permission', 'waiting:asked', 'waiting:done', 'working', 'silent', 'waiting:idle', 'ended'];

export const stateLabel = (s) => (s.state === 'waiting' ? `waiting:${s.reason}` : s.state);

const text = (value) => (typeof value === 'string' ? value : null);

export function foldSessions(db, home) {
  const files = readSessionFiles(home);
  transaction(db, () => {
    db.exec('DELETE FROM sessions');
    const insert = db.prepare(
      `INSERT OR REPLACE INTO sessions (tool, session_id, state, reason, pending, asked_flag, since, last_event, cwd, title,
         transcript_path, branch, repo_root) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const s of files) {
      insert.run(s.tool, s.sessionId, s.state, text(s.reason), s.pending ? 1 : 0, s.askedFlag ? 1 : 0, text(s.since),
        text(s.lastEvent), text(s.cwd), text(s.title), text(s.transcriptPath), text(s.branch), text(s.repoRoot));
    }
  });
}

// A `stat`, never a read.
function modifiedAt(file) {
  try {
    return file ? fs.statSync(file).mtimeMs : null;
  } catch {
    return null;
  }
}

// Whether a session that waits on an approval or an answer has moved on. A `stat`.
export function approvalCleared(row, written = modifiedAt(row.transcript_path)) {
  return Boolean(row.pending) && written !== null && written > Date.parse(row.since) + RESUMED_AFTER_MS;
}

function currentState(row, record, { now, silentMinutes }) {
  let { state, reason } = row;
  const written = modifiedAt(row.transcript_path);
  if (approvalCleared(row, written)) {
    [state, reason] = ['working', null];
  }
  if (state === 'working' && written !== null) {
    const active = Math.max(written, Date.parse(row.last_event) || 0);
    if (now - active >= silentMinutes * 60 * 1000) state = 'silent';
  }
  // Only a turn the hook saw end: the app's flag is the fallback for a question the hook did not catch.
  if (row.state === 'waiting' && !row.pending && record?.needs_user) reason = 'asked';
  return { state, reason };
}

// Where the session runs. The checkout is read from disk; a removed worktree falls back to the indexed repo that
// held it, which can no longer count as "the main checkout".
function place(row, resolve) {
  const head = row.repo_root ? { branch: row.branch, repoRoot: row.repo_root } : gitHead(row.cwd);
  const checkout = head.repoRoot ? readCheckout(head.repoRoot) : null;
  const indexed = row.cwd ? resolve.holding(row.cwd) : null;
  return {
    branch: row.branch ?? head.branch,
    identity: checkout?.identity ?? indexed?.identity ?? null,
    mainCheckout: checkout?.main === true,
    repo: checkout?.name ?? indexed?.name ?? null,
  };
}

// An archived session is left out of every read, but its id is still one that was shown: asking to open it is not
// asking for something unknown. `id` is `tool:id`.
export function isArchived(db, id) {
  return Boolean(db.prepare(
    `SELECT 1 FROM sessions s WHERE s.tool = 'claude' AND 'claude:' || s.session_id = ?
       AND (SELECT archived FROM desktop_records WHERE cli_id = s.session_id ORDER BY mtime DESC LIMIT 1) = 1`,
  ).get(id));
}

// Sessions the board leaves out (archived in the app, or hidden by a close) that never ended: they can still be alive
// in a folder. Only a check that something is open somewhere reads them (a sweep); `identity` and `branch` as `place` says.
export function hiddenLiveSessions(db) {
  const closed = closedLookup(db);
  const resolve = repoResolver(db.prepare('SELECT * FROM repos').all());
  const archived = db.prepare('SELECT archived FROM desktop_records WHERE cli_id = ? ORDER BY mtime DESC LIMIT 1');
  return db.prepare("SELECT * FROM sessions WHERE state != 'ended'").all()
    .filter((row) => (row.tool === 'claude' && archived.get(row.session_id)?.archived) || closed(row))
    .map((row) => ({ state: row.state, cwd: row.cwd, ...place(row, resolve) }));
}

// Archived sessions and those of a closed task are left out. Ended ones are returned, for the caller to hide.
export function loadSessions(db, config, { home, env, now = Date.now() }) {
  foldSessions(db, home);
  const rows = db.prepare('SELECT * FROM sessions').all();
  const claude = rows.filter((r) => r.tool === 'claude');
  let listed = true;
  if (claude.length) {
    const live = claude.filter((r) => r.state !== 'ended');
    const oldest = Math.min(now, ...(live.length ? live : claude).map((r) => Date.parse(r.since) || now));
    listed = syncDesktopRecords(db, desktopDir(env), { modifiedAfter: oldest - DAY });
  }
  const recordOf = db.prepare('SELECT * FROM desktop_records WHERE cli_id = ? ORDER BY mtime DESC LIMIT 1');
  const namedRecord = db.prepare('SELECT cli_id, title FROM desktop_records WHERE record_id = ? ORDER BY mtime DESC LIMIT 1');
  // The session that started this one, listed or not. With the records folder unreadable, nobody's is known.
  const parentOf = (record) => {
    if (!listed || !record?.parent_id) return null;
    const parent = namedRecord.get(record.parent_id);
    return { id: parent?.cli_id ?? null, title: parent?.title ?? null };
  };
  const closed = closedLookup(db);
  const repos = db.prepare('SELECT * FROM repos').all();
  const resolve = repoResolver(repos);
  const roadmaps = loadRoadmaps(db, config, { now });
  // Each look-up parses a repo's whole pull request list.
  const byRepo = new Map();
  const pullsOf = (identity) => {
    if (!byRepo.has(identity)) byRepo.set(identity, cachedOpenPulls(db, identity));
    return byRepo.get(identity);
  };

  return rows
    .flatMap((row) => {
      const record = row.tool === 'claude' ? recordOf.get(row.session_id) : undefined;
      // Archived in the app, or hidden by closing its task.
      if (record?.archived || closed(row)) return [];
      const title = record?.title ?? row.title;
      const where = place(row, resolve);
      let { state, reason } = currentState(row, record, { now, silentMinutes: config.silentMinutes });
      const pulls = where.identity ? pullsOf(where.identity) : [];
      const link = linkSession({ ...where, title, tool: row.tool, sessionId: row.session_id }, roadmaps, { pulls });
      const pull = openPull(link, where, pulls);
      if (state === 'waiting' && !reason) {
        const ready = (link && !link.probably && hasOpenPr(link.task, pull)) || isShipStep(title);
        reason = ready ? 'done' : 'idle';
      }
      const known = repos.find((r) => r.identity === where.identity);
      const repo = where.repo ?? (row.cwd ? path.basename(row.cwd) : null);
      return [{
        tool: row.tool,
        sessionId: row.session_id,
        // The app's own id, to open the session with. It stays inside: `sessionObject` takes it out.
        desktopId: desktopId(record),
        parent: parentOf(record),
        state,
        reason: state === 'waiting' ? reason : null,
        // The turn is still open on a question or an approval. It stays inside: `sessionObject` takes it out.
        pending: Boolean(row.pending),
        since: row.since,
        lastEvent: row.last_event,
        cwd: row.cwd,
        branch: where.branch,
        repo,
        project: link?.roadmap.project ?? known?.project ?? (repo ? (configProject(repo, config) ?? repo) : null),
        title,
        roadmap: link?.roadmap ?? null,
        task: link?.task ?? null,
        link: link?.via ?? null,
        probably: link?.probably ?? false,
        // What it is doing now and what comes next, when its tool keeps that.
        activity: activityOf({ ...row, state }, { env }),
        identity: where.identity,
        pull,
      }];
    })
    .sort(
      (a, b) =>
        ORDER.indexOf(stateLabel(a)) - ORDER.indexOf(stateLabel(b)) || String(b.since).localeCompare(String(a.since)),
    );
}
