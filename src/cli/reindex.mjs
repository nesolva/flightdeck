import { homeDir, loadConfig } from '../index/config.mjs';
import { openIndex } from '../index/db.mjs';
import { reindex, resolveRoot } from '../index/reindex.mjs';
import { explicitRoots } from './_index.mjs';
import { CliError, capped } from './_output.mjs';

const suggestion = ({ prefix, repos }) =>
  `suggestion: group ${repos.join(', ')} with config.json "projects": ${JSON.stringify({ [prefix]: [`${prefix}*`] })}`;

export default {
  summary: 'scan the roots and update the index (the only command that scans)',
  usage: 'fdeck reindex [--root <dir>]... [--all] [--json]',
  details: [
    '--root  scan only these folders (repeatable); what the index holds elsewhere is kept',
    '--json fields: type, roadmaps, unparsed, duplicates, repos, parsed, unchanged, unreadable, ms, suggestions',
  ],
  async run(ctx) {
    const started = performance.now();
    const home = homeDir(ctx.env);
    const config = loadConfig(home);
    let roots = explicitRoots(ctx.values, ctx.cwd);
    let prune = false;
    if (!roots.length) {
      roots = config.roots.map((value) => resolveRoot(value, home)).filter(Boolean);
      const missing = config.roots.filter((value) => !resolveRoot(value, home));
      missing.forEach((value) => ctx.warn(`root ${value} not found, skipped`));
      if (!roots.length) throw new CliError('none of the configured roots exists');
      // With a root missing (an unplugged disk, say) its rows are left alone.
      prune = !missing.length;
    }
    const db = await openIndex(home);
    const result = reindex(db, config, roots, { prune });
    const ms = Math.round(performance.now() - started);
    if (ctx.values.json) {
      ctx.json({ type: 'reindex', ...result, ms });
      return 0;
    }
    const lines = [
      `indexed ${result.roadmaps} roadmaps (${result.unparsed} unparsed, ${result.duplicates} duplicate copies hidden)` +
        ` · ${result.repos} repos · ${result.parsed} parsed, ${result.unchanged} unchanged · ${(ms / 1000).toFixed(1)}s`,
      ...(result.unreadable ? [`${result.unreadable} folders or files could not be read`] : []),
      ...result.suggestions.map(suggestion),
    ];
    capped(lines, { all: ctx.values.all, more: `${ctx.typed} --all` }).forEach(ctx.print);
    return 0;
  },
};
