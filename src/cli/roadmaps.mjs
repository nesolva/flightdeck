import { hiddenAsOld } from '../index/state.mjs';
import { roadmapLine, roadmapObject } from './_format.mjs';
import { readIndex } from './_index.mjs';
import { capped } from './_output.mjs';

export default {
  summary: 'every roadmap with its state',
  usage: 'fdeck roadmaps [--all] [--json] [--root <dir>]',
  details: [
    'States: needs you, stuck, in flight, unparsed, unknown (rows integrated, ready or deferred), idle,',
    '        replaced (the roadmap says it is deprecated or superseded), done.',
    '--all  every line, including roadmaps done for longer than doneHiddenDays',
    '--json fields: type, ref, state, repo, project, title, total, merged, inProgress, questions, path, error, updatedAt',
    'Exit 3 when there is no roadmap to list.',
  ],
  async run(ctx) {
    const { config, roadmaps, now } = await readIndex(ctx);
    const { all } = ctx.values;
    const visible = all
      ? roadmaps
      : roadmaps.filter((r) => !hiddenAsOld(r, { now, doneHiddenDays: config.doneHiddenDays }));
    const hidden = roadmaps.length - visible.length;
    if (ctx.values.json) {
      visible.forEach((roadmap) => ctx.json(roadmapObject(roadmap)));
      return visible.length ? 0 : 3;
    }
    if (!roadmaps.length) {
      ctx.print('no roadmaps in the index');
      return 3;
    }
    capped(visible.map(roadmapLine), { all, hidden, more: `${ctx.typed} --all` }).forEach(ctx.print);
    return 0;
  },
};
