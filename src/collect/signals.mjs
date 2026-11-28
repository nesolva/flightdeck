// What the collectors add to the indexed roadmaps: pull requests, localci failures and sessions.
import { settle } from '../index/query.mjs';
import { currentSessions } from './sessions.mjs';
import { attachPulls, fetchPulls, ghTargets, reposByIdentity } from './gh.mjs';
import { branchCommits } from './git.mjs';
import { failingSuites, fetchRuns, matchRuns } from './localci.mjs';
import { pool } from './run.mjs';

export const repoRows = (db) => db.prepare('SELECT * FROM repos').all();

// Adds `localFailing` (suite names) to each open pull request. Git is only asked about a repo with a failed run.
async function markLocalFailures(pulls, runs, env) {
  const failed = (runs ?? []).filter((each) => each.state === 'failed' && !each.infra);
  const open = [...pulls.values()].flatMap(({ repo, pulls: list }) =>
    (list ?? []).filter((pull) => pull.state === 'OPEN').map((pull) => ({ repo, pull })),
  );
  await pool(open, 8, async ({ repo, pull }) => {
    const mayMatch = failed.some((each) =>
      (each.heads ?? []).some((h) => (h.branch ? h.branch === pull.headRefName : h.repo?.toLowerCase() === repo.slug)),
    );
    if (!mayMatch) return;
    const { tips, shas } = await branchCommits(repo.path, pull.headRefName, { env });
    pull.localFailing = failingSuites(matchRuns(runs, { slug: repo.slug, branch: pull.headRefName, shas }), tips);
  });
}

// One line per tool, however many repos it failed for.
function warnings(pulls, localci) {
  const failed = [...pulls.values()].filter((each) => each.error);
  const lines = [];
  if (failed.length) {
    const count = failed.length > 1 ? ` in ${failed.length} repos` : '';
    lines.push(`gh: pull requests unknown${count} (${failed[0].error})`);
  }
  if (localci.error) lines.push(`localci: runs unknown (${localci.error})`);
  return lines;
}

export async function collectSignals(db, config, roadmaps, { env, home, now, debug }) {
  const repos = reposByIdentity(repoRows(db));
  const targets = ghTargets(roadmaps, repos, { now, doneHiddenDays: config.doneHiddenDays });
  const [pulls, localci, sessions] = await Promise.all([
    fetchPulls(db, config, targets, { env, debug }),
    fetchRuns(db, config, { env }),
    currentSessions(db, config, { env, home, now }),
  ]);
  await markLocalFailures(pulls, localci.runs, env);
  for (const roadmap of roadmaps) {
    attachPulls(roadmap, repos, pulls);
    roadmap.sessions = sessions.filter((session) => session.roadmap?.path === roadmap.path);
  }
  return { roadmaps: settle(roadmaps, config, now), repos, pulls, localci, sessions, warnings: warnings(pulls, localci) };
}
