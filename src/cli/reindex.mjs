import { homeDir, loadConfig } from '../index/config.mjs';
import { openIndex } from '../index/db.mjs';
import { desktopDir, syncDesktopRecords } from '../index/desktop.mjs';
import { unplacedSuggestions } from '../index/projects.mjs';
import { reindex, resolveRoot } from '../index/reindex.mjs';
import { explicitRoots } from './_index.mjs';
import { CliError, capped } from './_output.mjs';

// Repo names are folder names, and the line is a command to run: one that is not a plain word is quoted for the shell.
const quoted = (text) => `'${text.replaceAll("'", "'\\''")}'`;
const word = (text) => (/^[\w.][\w.-]*$/.test(text) ? text : quoted(text));

// A prefix names the group by its glob, as the app's Agrupar does; folders a desktop session added name the repos.
function suggestion({ prefix, source, repos }) {
  const name = source === 'prefix' ? prefix : repos[0];
  const globs = source === 'prefix' ? [`${prefix}${repos[0].charAt(prefix.length) || '-'}*`] : repos;
  const why = source === 'desktop' ? ' (a desktop session added one folder to the other)' : '';
  return `suggestion: group ${repos.join(', ')}${why} with fdeck project set ${word(name)} ${globs.map(quoted).join(' ')}`;
}

export default {
  summary: 'scan the roots and update the index (the only command that scans)',
  usage: 'fdeck reindex [--root <dir>]... [--all] [--json]',
  details: [
    '--root  scan only these folders (repeatable); what the index holds elsewhere is kept',
    '--json fields: type, roadmaps, unparsed, duplicates, repos, parsed, unchanged, unreadable, unreadableRoots, ms, suggestions',
    '        (each { source: "prefix", prefix, repos } or { source: "desktop", repos, added }; none names a repo that a',
    '        configured project holds)',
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
    ctx.closeAfter(db);
    const result = reindex(db, config, roots, { prune });
    result.unreadableRoots.forEach((root) => ctx.warn(`root ${root} could not be read: its roadmaps were kept as they were`));
    syncDesktopRecords(db, desktopDir(ctx.env));
    const suggestions = unplacedSuggestions(db, config);
    const ms = Math.round(performance.now() - started);
    if (ctx.values.json) {
      ctx.json({ type: 'reindex', ...result, suggestions, ms });
      return 0;
    }
    const lines = [
      `indexed ${result.roadmaps} roadmaps (${result.unparsed} unparsed, ${result.duplicates} duplicate copies hidden)` +
        ` · ${result.repos} repos · ${result.parsed} parsed, ${result.unchanged} unchanged · ${(ms / 1000).toFixed(1)}s`,
      ...(result.unreadable ? [`${result.unreadable} folders or files could not be read`] : []),
      ...suggestions.map(suggestion),
    ];
    capped(lines, { all: ctx.values.all, more: `${ctx.typed} --all` }).forEach(ctx.print);
    return 0;
  },
};
