// The "needs you" list, shared by `fdeck` and `fdeck waiting`.
import { needsYou, sessionItem } from '../index/needs-you.mjs';
import { truncate } from './_output.mjs';

export function needsList(roadmaps, sessions) {
  const linked = roadmaps.flatMap((roadmap) => needsYou(roadmap).map((item) => ({ ...item, updated: roadmap.updated })));
  const loose = sessions
    .filter((session) => !session.roadmap)
    .flatMap((session) => sessionItem(session) ?? [])
    .map((item) => ({ ...item, updated: 0 }));
  const rank = (item) => item.priority + (item.status === 'asked' ? 0.5 : 0);
  return [...linked, ...loose].sort((a, b) => rank(a) - rank(b) || b.updated - a.updated).map(({ updated, ...item }) => item);
}

const target = (item) => (item.ref ? `${item.ref}${item.id ? `:${item.id}` : ''}` : 'no task');

export function needsLine(item) {
  if (item.kind === 'question') return `question   ${item.ref}  ${item.count} open: ${truncate(item.title, 70)}`;
  const head = `${item.status.padEnd(9)}  ${target(item)}`;
  if (item.kind === 'session') return `${head}  ${item.tool}: ${truncate(item.title, 60)}`;
  if (item.kind === 'ready') return `${head}  PR #${item.pr} open, ready to integrate  ${truncate(item.title, 40)}`;
  if (item.kind === 'check') {
    const what = item.id ? `PR #${item.pr}` : `release PR #${item.pr}`;
    return `${head}  ${what}: ${truncate(item.checks.join(', '), 60)}`;
  }
  return `${head}  ${truncate(item.title, 70)}`;
}
