import { roadmapLine, roadmapObject } from './_format.mjs';
import { readIndex } from './_index.mjs';
import { needsLine, needsList } from './_needs.mjs';
import { capped } from './_output.mjs';

export default {
  summary: 'what needs you, then the roadmaps in flight (plain `fdeck`)',
  usage: 'fdeck [--all] [--json] [--root <dir>]',
  details: [
    '--json: needs-you items are the objects of `fdeck waiting --json`;',
    'in-flight roadmaps are the objects of `fdeck roadmaps --json`.',
    'Exit 3 when nothing needs you and nothing is in flight.',
  ],
  async run(ctx) {
    const { roadmaps, sessions } = await readIndex(ctx);
    const items = needsList(roadmaps, sessions);
    const inFlight = roadmaps.filter((r) => r.state === 'in flight');
    const empty = !items.length && !inFlight.length;
    if (ctx.values.json) {
      items.forEach((item) => ctx.json({ type: 'needs-you', ...item }));
      inFlight.forEach((roadmap) => ctx.json(roadmapObject(roadmap)));
      return empty ? 3 : 0;
    }
    if (empty) {
      ctx.print('nothing needs you and nothing is in flight');
      return 3;
    }
    const lines = [...items.map(needsLine), ...inFlight.map(roadmapLine)];
    capped(lines, { all: ctx.values.all, more: `${ctx.typed} --all` }).forEach(ctx.print);
    return 0;
  },
};
