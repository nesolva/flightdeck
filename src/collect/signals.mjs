// What the collectors add to the indexed roadmaps: pull requests, localci failures and sessions.
import { localTime } from '../cli/_time.mjs';
import { settle } from '../index/query.mjs';
import { applySnoozes } from '../index/snoozes.mjs';
import { currentSessions } from './sessions.mjs';
import { addSessionPull, attachPulls, fetchPulls, ghTargets, reposByIdentity, taskRepos } from './gh.mjs';
import { branchCommits } from './git.mjs';
import { NOT_INSTALLED, failingSuites, fetchRuns, matchRuns } from './localci.mjs';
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

// One line per repo whose open pull requests have checks that never started: nothing to fix in the code.
function notStartedLines(pulls) {
  return [...pulls.values()]
    .sort((a, b) => a.repo.name.localeCompare(b.repo.name))
    .flatMap(({ repo, pulls: list }) => {
      const open = (list ?? []).filter((pull) => pull.state === 'OPEN' && pull.checks.notStarted?.length);
      if (!open.length) return [];
      const count = open.reduce((sum, pull) => sum + pull.checks.notStarted.length, 0);
      const numbers = open.map((pull) => pull.number).sort((a, b) => a - b).map((number) => `#${number}`);
      return [`gh: ${count} ${count === 1 ? 'check' : 'checks'} never started in ${repo.name} (PR ${numbers.join(', ')})`];
    });
}

// One line per tool, however many repos it failed for. `only`: a set of repo identities, to speak of those alone.
function warnings(all, localci, only) {
  const pulls = only ? new Map([...all].filter(([identity]) => only.has(identity))) : all;
  const failed = [...pulls.values()].filter((each) => each.error);
  const lines = [];
  if (failed.length) {
    const count = failed.length > 1 ? ` in ${failed.length} repos` : '';
    // A fixed time, never an age: the daemon logs the line again whenever it changes. With several, the oldest.
    const read = failed.flatMap((each) => each.stale?.at ?? []);
    const since = read.length ? `, last read ${localTime(Math.min(...read))}` : '';
    lines.push(`gh: pull requests unknown${count} (${failed[0].error})${since}`);
  }
  // Most people do not have localci: not having it is no news.
  if (localci.error && localci.error !== NOT_INSTALLED) lines.push(`localci: runs unknown (${localci.error})`);
  return [...lines, ...notStartedLines(pulls)];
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
  return { roadmaps: settle(roadmaps, config, now), repos, pulls, localci, sessions, warnings: warnings(pulls, localci),
    // The same lines for some repos only: a command that prints one roadmap or project says nothing of the others.
    warningsFor: (identities) => warnings(pulls, localci, new Set(identities)) };
}
