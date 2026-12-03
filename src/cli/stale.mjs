import { activeRows } from '../index/needs-you.mjs';
import { roadmapLine, roadmapObject } from './_format.mjs';
import { readIndex } from './_index.mjs';
import { CliError, capped } from './_output.mjs';

const DAY = 24 * 60 * 60 * 1000;

export default {
  summary: 'unfinished roadmaps nothing has touched for N days',
  usage: 'fdeck stale [--days N] [--all] [--json] [--root <dir>]',
  options: { days: { type: 'string' } },
  details: [
    'Nothing changed in its files, pull requests or sessions for N days (default: staleDays). Longest first, whatever',
    'the state: one that needs you, or never started, is listed too. Deferred rows do not keep one unfinished.',
    '--json fields: those of `fdeck roadmaps --json` (type "roadmap"), plus idleDays',
    'Exit 3 when none is.',
  ],
  async run(ctx) {
    if (ctx.values.days !== undefined && !/^\d+$/.test(ctx.values.days)) {
      throw new CliError('--days needs a whole number: see fdeck help stale', 2);
    }
    const { config, roadmaps, now } = await readIndex(ctx);
    const days = Number(ctx.values.days ?? config.staleDays);
    const stale = roadmaps
      .filter((r) => !r.error && activeRows(r).length && now - r.updated >= days * DAY)
      .sort((a, b) => a.updated - b.updated)
      .map((roadmap) => ({ roadmap, idleDays: Math.floor((now - roadmap.updated) / DAY) }));
    if (ctx.values.json) {
      stale.forEach(({ roadmap, idleDays }) => ctx.json({ ...roadmapObject(roadmap), idleDays }));
    } else if (!stale.length) {
      ctx.print(`no unfinished roadmap has been untouched for ${days} days`);
    } else {
      const lines = stale.map(({ roadmap, idleDays }) => `${String(idleDays).padStart(3)}d  ${roadmapLine(roadmap)}`);
      capped(lines, { all: ctx.values.all, more: `${ctx.typed} --all` }).forEach(ctx.print);
    }
    return stale.length ? 0 : 3;
  },
};
