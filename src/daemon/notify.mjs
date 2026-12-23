// Which waits to tell the user about: once per item per state change, after `notify.afterMinutes`, for
// `notify.states`, never while snoozed. What was told is kept in the index, so a restart repeats nothing.
import { needsYou, sessionNeed } from '../index/needs-you.mjs';
import { wordsFor } from '../index/language.mjs';
import { transaction } from '../index/db.mjs';
import { unsnoozed } from '../index/snoozes.mjs';
import { roadmapState } from '../index/state.mjs';
import { roadmapId, sessionId, taskKey } from '../server/views.mjs';

const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;
const KEPT_DAYS = 30;

const LEADS = {
  permission: 'Necesita tu permiso',
  asked: 'Te preguntó algo',
  done: 'Listo para integrar',
  idle: 'Terminó su turno',
  silent: 'No da señales: puede haber muerto',
  ready: 'Listo para integrar',
  'needs you': 'Una tarea te necesita',
  'changes asked': 'Cambios pedidos',
  blocked: 'Una tarea está bloqueada',
  failing: 'Un check falla',
  stuck: 'Un roadmap está parado',
};

export const sessionState = (session) => sessionNeed(session) ?? (session.state === 'waiting' ? session.reason : session.state);

const note = (state, where, title, target) => ({ state, where, title, target });
const written = ({ state, where, title, target }, tr) =>
  ({ title: 'Flightdeck', subtitle: where, body: `${tr(LEADS[state] ?? state)}: ${title}`, target });

// What a click on a notification can act on, with the board's ids: `open` for /api/open, `task` and `roadmap` for the
// app's screens, `snooze` for /api/snooze. Never a path or a link.
const target = ({ open = null, task = null, roadmap = null, snooze = null }) => ({ open, task, roadmap, snooze });

// A task's row, as the board names it. An item of no row (a stuck roadmap, a release pull request) leads to its
// roadmap alone.
function itemTarget(roadmap, tid) {
  const row = tid ? roadmap.tasks.find((task) => task.tid === tid) : null;
  if (!row) return target({ roadmap: roadmapId(roadmap.path) });
  const key = taskKey(roadmap, row);
  return target({ open: key, task: key, snooze: key });
}

// A session's wait started at its last state change, which the mark holds: each change is a new wait.
function sessionWaits(sessions, roadmaps) {
  const taskOf = ({ roadmap, task }) => {
    const mine = task && roadmaps.find((each) => each.path === roadmap?.path);
    const row = mine?.tasks.find((each) => each.ord === task.ord);
    return row ? taskKey(mine, row) : null;
  };
  return sessions.map((session) => {
    const state = sessionState(session);
    const where = [session.repo, session.roadmap && `${session.roadmap.ref}:${session.task.tid}`].filter(Boolean).join(' · ');
    return {
      key: `session:${session.tool}:${session.sessionId}`,
      state,
      mark: `${state}@${session.since}`,
      since: Date.parse(session.since) || null,
      snoozed: Boolean(session.snoozed),
      note: note(state, where || session.tool, session.title || session.branch || session.tool,
        target({ open: sessionId(session), task: taskOf(session), snooze: sessionId(session) })),
    };
  });
}

// Task rows, pull requests and stuck roadmaps carry no time of their own: their wait starts when first seen.
function itemWaits(roadmaps, config, now) {
  return roadmaps.flatMap((roadmap) => {
    const plain = unsnoozed(roadmap);
    const items = needsYou(plain)
      // A gate is a step you set yourself: it is listed, not announced.
      .filter((item) => item.kind !== 'session' && item.kind !== 'gate')
      .map((item) => ({ ...item, state: item.kind === 'task' ? item.status : item.kind === 'check' ? 'failing' : 'ready' }));
    if (roadmapState(plain, { now, staleDays: config.staleDays }) === 'stuck') {
      items.push({ state: 'stuck', id: null, title: roadmap.title ?? roadmap.slug });
    }
    return items.map((item) => ({
      key: `item:${roadmap.path}:${item.id ?? item.pr ?? ''}:${item.state}`,
      state: item.state,
      mark: item.checks ? `${item.state}:${item.checks.join(',')}` : item.state,
      since: null,
      snoozed: Boolean(roadmap.snoozed?.all || roadmap.snoozed?.tasks.has(item.id)),
      note: note(item.state, item.id ? `${roadmap.ref}:${item.id}` : roadmap.ref, item.title ?? '',
        itemTarget(roadmap, item.id)),
      roadmap,
    }));
  });
}

// Returns the notifications due at `now`, as { key, state, note }, and records them as told. The claim is made under
// the write lock, so two daemons cannot both tell the same one.
export function dueNotifications(db, { sessions, roadmaps }, { config, now }) {
  const tr = wordsFor(db, config);
  const wanted = new Set(config.notify.states);
  const after = config.notify.afterMinutes * MINUTE;
  const waits = [...sessionWaits(sessions, roadmaps), ...itemWaits(roadmaps, config, now)]
    .filter((wait) => wanted.has(wait.state));
  return transaction(db, () => {
    const find = db.prepare('SELECT * FROM notifications WHERE key = ?');
    const start = db.prepare(
      'INSERT OR REPLACE INTO notifications (key, mark, since, notified_at, seen_at) VALUES (?, ?, ?, NULL, ?)',
    );
    const see = db.prepare('UPDATE notifications SET seen_at = ? WHERE key = ?');
    const tell = db.prepare('UPDATE notifications SET notified_at = ? WHERE key = ?');
    const due = [];
    for (const wait of waits) {
      let row = find.get(wait.key);
      if (!row || row.mark !== wait.mark) {
        start.run(wait.key, wait.mark, wait.since ?? now, now);
        row = find.get(wait.key);
      } else see.run(now, wait.key);
      if (row.notified_at !== null || wait.snoozed || now - row.since < after) continue;
      tell.run(now, wait.key);
      // A session wait older than `staleDays` is a dead session, or one from before the daemon: telling all of them
      // at once would bury the live ones.
      if (wait.since !== null && now - wait.since >= config.staleDays * DAY) continue;
      due.push({ key: wait.key, state: wait.state, note: written(wait.note, tr) });
    }

    // An item that went away is forgotten, so that coming back counts as new. Only when its roadmap could be read in
    // full: losing gh must not repeat anything. Sessions keep their row, since their mark tells waits apart.
    const present = new Set(waits.map((wait) => wait.key));
    const drop = db.prepare('DELETE FROM notifications WHERE key = ?');
    const readable = roadmaps.filter((roadmap) => roadmap.ghKnown);
    for (const { key } of db.prepare("SELECT key FROM notifications WHERE key LIKE 'item:%'").all()) {
      const roadmap = readable.find((each) => key.startsWith(`item:${each.path}:`));
      // A failing check can be a localci suite, which also needs localci to be read.
      if (!roadmap || present.has(key) || (key.endsWith(':failing') && !roadmap.localKnown)) continue;
      drop.run(key);
    }
    db.prepare('DELETE FROM notifications WHERE seen_at < ?').run(now - KEPT_DAYS * DAY);
    return due;
  });
}
