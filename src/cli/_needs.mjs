// The "needs you" list, shared by `fdeck` and `fdeck waiting`, and the open questions, which are not on it.
import { childAskedItem, needsYou, openQuestions, sessionItem } from '../index/needs-you.mjs';
import { isWithin } from '../index/paths.mjs';
import { isPinned } from '../index/snoozes.mjs';
import { conflictMark } from './_format.mjs';
import { truncate } from './_output.mjs';
import { shortId } from './_sessions.mjs';

const keyOf = (tool, sessionId) => `${tool}:${sessionId}`;
const rank = (item) => item.priority + (item.status === 'asked' || item.status === 'child asked' ? 0.5 : 0);
const byUrgency = (a, b) => rank(a.item) - rank(b.item) || b.updated - a.updated;

// A session that asks goes under the live session that started it, since that one answers it; a permission is only
// yours to give, so it stays on top. A parent with no item of its own gets one (`standIn`), as urgent as its most
// urgent child. `entries` are { item, session, updated }; returns the items, each parent followed by its children.
function nest(entries, sessions, standIn) {
  const known = new Map(sessions.map((s) => [keyOf(s.tool, s.sessionId), s]));
  const listed = new Map(entries.filter((e) => e.session).map((e) => [e.session, e]));
  const under = new Map();
  const queue = [...entries];
  // A stand-in joins the queue, so that it can go under its own parent too.
  for (const entry of queue) {
    const { item, session } = entry;
    const id = item.status === 'permission' ? null : session?.parent?.id;
    const parent = id ? known.get(keyOf(session.tool, id)) : null;
    if (!parent || parent.state === 'ended') continue;
    let above = listed.get(parent);
    if (!above) {
      above = { ...standIn(parent), session: parent, standIn: true };
      listed.set(parent, above);
      queue.push(above);
    }
    // Two records that name each other as parent are both left on top.
    let up = above;
    while (up && up !== entry) up = under.get(up);
    if (up) continue;
    under.set(entry, above);
    item.parent = session.parent;
    if (above.standIn) above.updated = Math.max(above.updated, entry.updated);
  }
  const children = Map.groupBy(under.keys(), (entry) => under.get(entry));
  const walk = (list) => list.sort(byUrgency).flatMap((e) => [e.item, ...walk(children.get(e) ?? [])]);
  return walk(queue.filter((entry) => !under.has(entry)));
}

// With `--root`, a loose session counts only when it runs under one of them. The collectors keep them all, since a
// live session guards its branch wherever its worktree is.
// `pins` is the focus filter: with it, only what a pin covers is listed, plus the parent a listed child goes under.
// `annotate` adds what a caller needs from an item's roadmap (null for a loose session): two roadmaps can share a ref.
export function needsList(roadmaps, sessions, roots = [], pins = null, annotate = (item) => item) {
  const wanted = (item, path) => !pins || isPinned(pins, item, path);
  const entry = (item, roadmap, session) => ({
    item: { ...annotate(item, roadmap) }, session, updated: roadmap?.updated ?? 0,
  });
  const sessionOf = (item) =>
    item.kind === 'session' ? sessions.find((s) => s.tool === item.tool && s.sessionId === item.sessionId) : null;
  const linked = roadmaps.flatMap((roadmap) =>
    needsYou(roadmap)
      .filter((item) => wanted(item, roadmap.path))
      .map((item) => entry(item, roadmap, sessionOf(item))));
  const loose = sessions
    .filter((session) => !session.roadmap && !session.snoozed && (!roots.length || roots.some((r) => session.cwd && isWithin(r, session.cwd))))
    .flatMap((session) => {
      const item = sessionItem(session);
      return item && wanted(item, null) ? [entry(item, null, session)] : [];
    });
  return nest([...linked, ...loose], sessions, (session) =>
    entry(childAskedItem(session), roadmaps.find((r) => r.path === session.roadmap?.path) ?? null, session));
}

// One per roadmap with open questions, the last one to change first. With `pins`, only what a pin covers.
export function questionList(roadmaps, pins = null, annotate = (found) => found) {
  return [...roadmaps]
    .sort((a, b) => b.updated - a.updated)
    .flatMap((roadmap) => {
      const found = openQuestions(roadmap);
      return found && (!pins || isPinned(pins, {}, roadmap.path)) ? [annotate(found, roadmap)] : [];
    });
}

export const questionLine = ({ ref, count, title }) => `question   ${ref}  ${count} open: ${truncate(title, 70)}`;

const target = (item) => (item.ref ? `${item.ref}${item.id ? `:${item.id}` : ''}` : 'no task');

function itemText(item) {
  const head = `${item.status.padEnd(9)}  ${target(item)}`;
  if (item.kind === 'gate') return `${head}  ${truncate(item.gate, 70)}`;
  if (item.kind === 'session') return `${head}  ${item.tool} ${shortId(item.sessionId)}: ${truncate(item.title, 60)}`;
  if (item.kind === 'ready') return `${head}  PR #${item.pr} open, ready to integrate  ${truncate(item.title, 40)}`;
  if (item.kind === 'check') {
    const what = item.id ? `PR #${item.pr}` : `release PR #${item.pr}`;
    return `${head}  ${what}: ${truncate(item.checks.join(', '), 60)}`;
  }
  return `${head}  ${truncate(item.question ? `${item.title}: ${item.question}` : item.title, item.question ? 110 : 70)}`;
}

// The list as text: a nested child is indented under its parent's line, one step per level.
export function needsLines(items) {
  const depths = new Map();
  return items.map((item) => {
    const depth = item.parent ? (depths.get(keyOf(item.tool, item.parent.id)) ?? 0) + 1 : 0;
    if (item.kind === 'session') depths.set(keyOf(item.tool, item.sessionId), depth);
    return `${'  '.repeat(depth)}${itemText(item)}${conflictMark(item.conflict)}`;
  });
}
