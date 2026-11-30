// What the collectors add to the indexed roadmaps: pull requests, localci failures and sessions.
import { settle } from '../index/query.mjs';
import { applySnoozes } from '../index/snoozes.mjs';
import { currentSessions } from './sessions.mjs';
import { addSessionPull, attachPulls, fetchPulls, ghTargets, reposByIdentity, taskRepos } from './gh.mjs';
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

// Whether gh answered for every repo this roadmap touches.
function ghKnown(roadmap, repos, pulls) {
  const involved = [repos.get(roadmap.identity), ...roadmap.tasks.flatMap((task) => taskRepos(task, roadmap, repos))];
  return involved.filter(Boolean).every((repo) => pulls.has(repo.identity) && !pulls.get(repo.identity).error);
}

// `keptWarm`: the daemon is refreshing the caches, so a command takes what is there. `cacheOnly`: never call gh or
// localci, for the app server, which lives beside the daemon that does. `reload`: reads the roadmaps again once the
// tools have answered, for a caller whose index may be scanned meanwhile: a snooze must not be judged on old rows.
export async function collectSignals(db, config, loaded, { env, home, now, debug, keptWarm = false, cacheOnly = false, reload }) {
  let roadmaps = loaded;
  const repos = reposByIdentity(repoRows(db));
  const targets = ghTargets(roadmaps, repos, { now, doneHiddenDays: config.doneHiddenDays });
  const [pulls, localci] = await Promise.all([
    fetchPulls(db, config, targets, { env, debug, keptWarm, cacheOnly }),
    fetchRuns(db, config, { env, keptWarm, cacheOnly }),
  ]);
  await markLocalFailures(pulls, localci.runs, env);
  // From here on nothing waits, so no scan can come in between.
  if (reload) roadmaps = reload();
  // After the fetch: linking reads the pull requests from the cache, which is empty the first time.
  const sessions = currentSessions(db, config, { env, home, now });
  for (const roadmap of roadmaps) {
    attachPulls(roadmap, repos, pulls);
    roadmap.sessions = sessions.filter((session) => session.roadmap?.path === roadmap.path);
    for (const session of roadmap.sessions.filter((each) => each.pull)) {
      const task = roadmap.tasks.find((each) => each.ord === session.task.ord);
      if (task) addSessionPull(task, session, repos, pulls);
    }
    roadmap.ghKnown = ghKnown(roadmap, repos, pulls);
    roadmap.localKnown = Boolean(localci.runs) && !localci.error;
  }
  applySnoozes(db, { roadmaps, sessions }, now);
  return { roadmaps: settle(roadmaps, config, now), repos, pulls, localci, sessions, warnings: warnings(pulls, localci) };
}
