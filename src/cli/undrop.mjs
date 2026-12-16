import { removeDrop } from '../index/drops.mjs';
import { loadRoadmaps } from '../index/query.mjs';
import { openReading } from './_index.mjs';
import { CliError } from './_output.mjs';
import { roadmapNamed } from './drop.mjs';

export default {
  summary: 'bring back a roadmap that fdeck drop retired',
  usage: 'fdeck undrop <roadmap> [--json] [--root <dir>]',
  details: [
    '<roadmap> is what fdeck drop takes. Its state is then what its files say again.',
    '--json fields: type "undrop", ref',
    'Exit 1 when it is not dropped or nothing matches, 2 when several roadmaps match or <roadmap> is a task.',
  ],
  positionals: 1,
  async run(ctx) {
    const [query] = ctx.positionals;
    if (!query) throw new CliError('undrop needs a roadmap: see fdeck help undrop', 2);
    const { db, config, roots, now } = await openReading(ctx);
    const roadmap = roadmapNamed(ctx, loadRoadmaps(db, config, { roots, now }), query, 'undrop');
    if (!roadmap) return 2;
    if (!removeDrop(db, roadmap.path)) throw new CliError(`${roadmap.ref} is not dropped`);
    if (ctx.values.json) ctx.json({ type: 'undrop', ref: roadmap.ref });
    else ctx.print(`undropped ${roadmap.ref}`);
    return 0;
  },
};
