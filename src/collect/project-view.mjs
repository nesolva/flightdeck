// What both the app and `fdeck project show` say of one project's repos: each one's git state and pull requests.
import { reposByIdentity } from './gh.mjs';
import { repoState } from './git.mjs';
import { fetchProjectPulls } from './project-pulls.mjs';
import { pool } from './run.mjs';
import { repoRows } from './signals.mjs';

const UNKNOWN_PULLS = { open: null, reviewRequested: null, abandoned: null };

// Returns { name, configured, repos, warnings }, or null when no indexed repo belongs to `name`. A value nobody could
// read is null, never an empty list. `name` is only compared with indexed project names.
export async function projectRepos(name, { db, config, env, now = Date.now(), cacheOnly = false, keptWarm = false, debug }) {
  const rows = repoRows(db).filter((row) => row.project === name);
  if (!rows.length) return null;
  const repos = reposByIdentity(rows);
  const [{ byRepo, warnings }, states] = await Promise.all([
    fetchProjectPulls(db, config, repos, { env, now, debug, keptWarm, cacheOnly }),
    pool([...repos.values()], 8, (repo) => repoState(repo.path, { env })),
  ]);
  const list = [...repos.values()].map((repo, at) => {
    const found = byRepo.get(repo.identity);
    return {
      name: repo.name,
      ...states[at],
      remote: Boolean(repo.origin),
      reviewsIgnored: found?.reviewsIgnored ?? false,
      pulls: found
        ? { open: found.open, reviewRequested: found.reviewRequested, abandoned: found.abandoned }
        : { ...UNKNOWN_PULLS },
    };
  }).sort((a, b) => a.name.localeCompare(b.name));
  return { name, configured: Object.hasOwn(config.projects ?? {}, name), repos: list, warnings };
}
