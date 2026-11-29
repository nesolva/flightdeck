import { peek, put } from '../collect/cache.mjs';
import { measureWorktree, readRepos } from '../collect/git.mjs';
import { pool } from '../collect/run.mjs';
import { repoRows } from '../collect/signals.mjs';
import { openReading } from './_index.mjs';
import { capped, truncate } from './_output.mjs';
import { age } from './_time.mjs';

const size = (bytes) =>
  bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(1)} GB` : `${Math.round(bytes / 1024 ** 2)} MB`;

export default {
  summary: 'the disk your worktrees and their build output take',
  usage: 'fdeck disk [--refresh] [--all] [--json] [--root <dir>]',
  options: { refresh: { type: 'boolean' } },
  details: [
    'Every worktree of the repos under the roots, main checkouts included, largest first. A worktree does not count',
    'the ones nested in it. Build output: folders named in buildDirs that git ignores.',
    'A size is measured the first time a worktree is seen and then kept: --refresh measures all of them again.',
    '--json fields: type "worktree", repo, project, path, branch, main, bytes, buildBytes, buildDirs, measuredAt',
    'Exit 3 when there is no worktree.',
  ],
  async run(ctx) {
    const { db, config, roots } = await openReading(ctx);
    const repos = await readRepos(repoRows(db), { env: ctx.env, roots, branches: false });
    const all = repos.flatMap((repo) =>
      repo.worktrees.filter((w) => !w.prunable).map((worktree) => ({ repo, worktree })),
    );
    const paths = all.map(({ worktree }) => worktree.path);
    const measured = await pool(all, 4, async ({ repo, worktree }) => {
      const key = `disk:${worktree.path}`;
      let known = ctx.values.refresh ? null : peek(db, key);
      if (!known) {
        const { build, ...value } = await measureWorktree(worktree.path, { buildDirs: config.buildDirs, worktrees: paths, env: ctx.env });
        known = { value, fetchedAt: Date.now() };
        put(db, key, known, known.fetchedAt);
      }
      return {
        repo: repo.name, project: repo.project, path: worktree.path, branch: worktree.branch, main: worktree.main,
        ...known.value, measuredAt: known.fetchedAt,
      };
    });
    measured.sort((a, b) => b.bytes - a.bytes);
    if (ctx.values.json) {
      measured.forEach((w) => ctx.json({ type: 'worktree', ...w, measuredAt: new Date(w.measuredAt).toISOString() }));
    } else if (!measured.length) {
      ctx.print('no worktree');
    } else {
      const sum = (key) => measured.reduce((total, w) => total + w[key], 0);
      const oldest = age(Math.min(...measured.map((w) => w.measuredAt)), Date.now());
      const total = `total ${size(sum('bytes'))} in ${measured.length} worktrees, ${size(sum('buildBytes'))} build output` +
        ` · oldest size ${oldest} old (--refresh)`;
      const lines = measured.map(
        (w) => `${size(w.bytes).padStart(8)}  ${`build ${size(w.buildBytes)}`.padEnd(14)}  ${w.repo}  ` +
          `${w.main ? 'main checkout' : truncate(w.branch ?? 'detached', 60)}`,
      );
      capped([total, ...lines], { all: ctx.values.all, more: `${ctx.typed} --all` }).forEach(ctx.print);
    }
    return measured.length ? 0 : 3;
  },
};
