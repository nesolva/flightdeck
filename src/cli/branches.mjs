import { forgottenBranches, readRepos } from '../collect/git.mjs';
import { repoRows } from '../collect/signals.mjs';
import { configProject } from '../index/projects.mjs';
import { readIndex } from './_index.mjs';
import { CliError, capped, truncate } from './_output.mjs';

const why = (item) => {
  if (item.why === 'merged') return item.pr ? `merged (PR #${item.pr})` : 'merged';
  return `idle ${item.idleDays}d${item.prUnknown ? ' (PR unknown)' : ''}`;
};

// A repo is the user's work in Flightdeck when a roadmap is theirs or a configured project holds it: projects that
// were only detected do not count (0008).
function inScope(db, config, repos) {
  const withRoadmap = new Set(db.prepare('SELECT DISTINCT identity FROM roadmaps WHERE identity IS NOT NULL').all()
    .map((row) => row.identity));
  return new Set(repos.filter((repo) => withRoadmap.has(repo.identity) || configProject(repo.name, config))
    .map((repo) => repo.identity));
}

export default {
  summary: 'branches that were left behind',
  usage: 'fdeck branches --forgotten [--every-repo] [--all] [--json] [--root <dir>]',
  options: { forgotten: { type: 'boolean' }, 'every-repo': { type: 'boolean' } },
  details: [
    'Forgotten: merged and still here, or no open pull request, no commit for staleDays and no live session.',
    'Only repos with a roadmap or in a configured project are listed; --every-repo lists the others too.',
    '"PR unknown": the pull requests could not be read, or only the last 100 were. Merged ones come first.',
    '--json fields: type "branch", repo, project, branch, why (merged, stale), pr, prUnknown, lastCommit, idleDays,',
    '       worktree (path or null)',
    'Exit 3 when there is none.',
  ],
  async run(ctx) {
    if (!ctx.values.forgotten) throw new CliError('branches lists forgotten ones: fdeck branches --forgotten', 2);
    const { db, config, roots, now, pulls, sessions } = await readIndex(ctx);
    const repos = await readRepos(repoRows(db), { env: ctx.env, roots });
    const wanted = ctx.values['every-repo'] ? null : inScope(db, config, repos);
    const lists = await Promise.all(repos.map((repo) =>
      forgottenBranches(repo, { data: pulls.get(repo.identity), sessions, now, staleDays: config.staleDays })));
    const all = lists.flatMap((list, at) => list.map((item) => ({ item, listed: !wanted || wanted.has(repos[at].identity) })));
    const left = all.filter((each) => !each.listed).length;
    const found = all.filter((each) => each.listed).map((each) => each.item)
      .sort((a, b) => (a.why === b.why ? b.idleDays - a.idleDays : a.why === 'merged' ? -1 : 1));
    if (ctx.values.json) {
      found.forEach((item) => ctx.json({ type: 'branch', ...item, lastCommit: new Date(item.lastCommit).toISOString() }));
    } else if (!found.length) {
      ctx.print('no forgotten branch');
    } else {
      const lines = found.map(
        (item) => `${why(item).padEnd(22)}  ${item.repo}  ${truncate(item.branch, 60)}${item.worktree ? '  +worktree' : ''}`,
      );
      capped(lines, { all: ctx.values.all, more: `${ctx.typed} --all` }).forEach(ctx.print);
    }
    if (left && !ctx.values.json) {
      ctx.print(`… ${left} more in repos with no roadmap or project: fdeck branches --forgotten --every-repo`);
    }
    return found.length ? 0 : 3;
  },
};
