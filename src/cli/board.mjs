import { needsYou } from '../index/needs-you.mjs';
import { roadmapLine, roadmapObject } from './_format.mjs';
import { readIndex } from './_index.mjs';
import { capped, truncate } from './_output.mjs';

const itemLine = (item) =>
  item.kind === 'question'
    ? `question   ${item.ref}  ${item.count} open: ${truncate(item.title, 70)}`
    : `${item.status.padEnd(9)}  ${item.ref}${item.id ? `:${item.id}` : ''}  ${truncate(item.title, 70)}`;

export default {
  summary: 'what needs you, then the roadmaps in flight (plain `fdeck`)',
  usage: 'fdeck [--all] [--json] [--root <dir>]',
  details: [
    '--json fields: needs-you items are type "needs-you" with kind, priority, ref, id, status, count, title;',
    'in-flight roadmaps are the objects of `fdeck roadmaps --json`.',
    'Exit 3 when nothing needs you and nothing is in flight.',
  ],
  async run(ctx) {
    const { roadmaps } = await readIndex(ctx);
    const items = roadmaps
      .flatMap((roadmap) => needsYou(roadmap).map((item) => ({ ...item, updated: roadmap.updated })))
      .sort((a, b) => a.priority - b.priority || b.updated - a.updated);
    const inFlight = roadmaps.filter((r) => r.state === 'in flight');
    const empty = !items.length && !inFlight.length;
    if (ctx.values.json) {
      items.forEach(({ updated, ...item }) => ctx.json({ type: 'needs-you', ...item }));
      inFlight.forEach((roadmap) => ctx.json(roadmapObject(roadmap)));
      return empty ? 3 : 0;
    }
    if (empty) {
      ctx.print('nothing needs you and nothing is in flight');
      return 3;
    }
    const lines = [...items.map(itemLine), ...inFlight.map(roadmapLine)];
    capped(lines, { all: ctx.values.all, more: `${ctx.typed} --all` }).forEach(ctx.print);
    return 0;
  },
};
