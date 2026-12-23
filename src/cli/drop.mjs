import { addDrop } from '../index/drops.mjs';
import { loadRoadmaps } from '../index/query.mjs';
import { find } from './_find.mjs';
import { openReading } from './_index.mjs';
import { CliError } from './_output.mjs';
import { localTime } from './_time.mjs';

// The roadmap a ref names, for `drop` and `undrop`: one roadmap, never a task.
export function roadmapNamed(ctx, roadmaps, query, command) {
  const found = find(roadmaps, query, ctx.cwd);
  if (found.kind === 'task') throw new CliError(`${command} takes a roadmap, not a task: ${query}`, 2);
  if (!found.matches.length) throw new CliError(`no roadmap "${query}"`);
  if (found.matches.length > 1) {
    ctx.print(`"${query}" matches ${found.matches.length} roadmaps; give the repo/folder ref or a path`);
    found.matches.slice(0, 9).forEach(({ roadmap }) => ctx.print(`${roadmap.ref}  ${roadmap.dir}`));
    return null;
  }
  return found.matches[0].roadmap;
}

export default {
  summary: 'retire a roadmap you gave up on, without touching the project',
  usage: 'fdeck drop <roadmap> [--reason <text>] [--json] [--root <dir>]',
  options: { reason: { type: 'string' } },
  details: [
    '<roadmap> is what fdeck show takes: its repo/folder ref, its folder name, its repo, or a path.',
    'The roadmap is then `replaced`, as if its Status line said superseded: it leaves fdeck waiting, the app\'s «Waiting for you»',
    'and the in-flight counts. fdeck show still shows it, with the reason and the date. Kept in Flightdeck only: no',
    'roadmap or task file is touched, so it needs no commit. Dropping again replaces the reason. fdeck undrop reverses it.',
    'Agents: when the user abandons a roadmap, run this with --reason.',
    '--json fields: type "drop", ref, reason (or null), at (ISO time)',
    'Exit 1 when nothing matches, 2 when several do or <roadmap> is a task.',
  ],
  positionals: 1,
  async run(ctx) {
    const [query] = ctx.positionals;
    if (!query) throw new CliError('drop needs a roadmap: see fdeck help drop', 2);
    const { db, config, roots, now } = await openReading(ctx);
    const roadmap = roadmapNamed(ctx, loadRoadmaps(db, config, { roots, now }), query, 'drop');
    if (!roadmap) return 2;
    const reason = ctx.values.reason?.trim() || null;
    addDrop(db, { path: roadmap.path, ref: roadmap.ref, reason }, now);
    const at = new Date(now).toISOString();
    if (ctx.values.json) ctx.json({ type: 'drop', ref: roadmap.ref, reason, at });
    else ctx.print(`dropped ${roadmap.ref}${reason ? `: ${reason}` : ''} (${localTime(now)})`);
    return 0;
  },
};
