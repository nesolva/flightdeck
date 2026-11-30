// The "needs you" list, shared by `fdeck` and `fdeck waiting`, and the open questions, which are not on it.
import { needsYou, openQuestions, sessionItem } from '../index/needs-you.mjs';
import { isWithin } from '../index/paths.mjs';
import { isPinned } from '../index/snoozes.mjs';
import { conflictMark } from './_format.mjs';
import { truncate } from './_output.mjs';
import { shortId } from './_sessions.mjs';

// With `--root`, a loose session counts only when it runs under one of them. The collectors keep them all, since a
// live session guards its branch wherever its worktree is.
// `pins` is the focus filter: with it, only what a pin covers is listed.
// `annotate` adds what a caller needs from an item's roadmap (null for a loose session): two roadmaps can share a ref.
export function needsList(roadmaps, sessions, roots = [], pins = null, annotate = (item) => item) {
  const wanted = (item, path) => !pins || isPinned(pins, item, path);
  const linked = roadmaps.flatMap((roadmap) =>
    needsYou(roadmap)
      .filter((item) => wanted(item, roadmap.path))
      .map((item) => ({ ...annotate(item, roadmap), updated: roadmap.updated })));
  const loose = sessions
    .filter((session) => !session.roadmap && !session.snoozed && (!roots.length || roots.some((r) => session.cwd && isWithin(r, session.cwd))))
    .flatMap((session) => sessionItem(session) ?? [])
    .filter((item) => wanted(item, null))
    .map((item) => ({ ...annotate(item, null), updated: 0 }));
  const rank = (item) => item.priority + (item.status === 'asked' ? 0.5 : 0);
  return [...linked, ...loose].sort((a, b) => rank(a) - rank(b) || b.updated - a.updated).map(({ updated, ...item }) => item);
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
  if (item.kind === 'session') return `${head}  ${item.tool} ${shortId(item.sessionId)}: ${truncate(item.title, 60)}`;
  if (item.kind === 'ready') return `${head}  PR #${item.pr} open, ready to integrate  ${truncate(item.title, 40)}`;
  if (item.kind === 'check') {
    const what = item.id ? `PR #${item.pr}` : `release PR #${item.pr}`;
    return `${head}  ${what}: ${truncate(item.checks.join(', '), 60)}`;
  }
  return `${head}  ${truncate(item.title, 70)}`;
}

export const needsLine = (item) => `${itemText(item)}${conflictMark(item.conflict)}`;
