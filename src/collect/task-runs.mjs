// The localci runs of a task's branches, in any of its repos. Shared by `fdeck show` and the app.
import { branchCommits } from './git.mjs';
import { taskRepos } from './gh.mjs';
import { matchRuns } from './localci.mjs';

// Newest first, each run once.
export async function taskRuns({ task, roadmap, repos, localci, env }) {
  const matches = [];
  for (const repo of taskRepos(task, roadmap, repos)) {
    const heads = task.pulls.filter((p) => p.identity === repo.identity).map((p) => p.headRefName);
    for (const branch of new Set([task.detail?.branch, ...heads].filter(Boolean))) {
      const { shas } = await branchCommits(repo.path, branch, { env });
      matches.push(...matchRuns(localci.runs, { slug: repo.slug, branch, shas }));
    }
  }
  const runs = new Map(matches.map(({ run: each }) => [each.id, each]));
  return [...runs.values()].sort((a, b) => b.created - a.created);
}

// Only `--affected` is stored: a run of hand-picked specs reads as full.
export const runScope = (each) => (each.affected ? 'affected' : 'full');

export const runSeconds = (each) =>
  each.started && each.finished ? Math.round((each.finished - each.started) / 1000) : null;
