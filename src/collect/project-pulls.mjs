// The open pull requests of the repos a configured project places: who wrote each, which ask the user for a review and
// which are abandoned. One `gh pr list --state open` per repo, and one `gh search` for the review requests of all of
// them, each cached. What gh did not answer is null: unknown, never an empty list.
import fs from 'node:fs';
import os from 'node:os';
import { localTime } from '../cli/_time.mjs';
import { globMatcher } from '../index/glob.mjs';
import { configProject } from '../index/projects.mjs';
import { cached } from './cache.mjs';
import { gh } from './gh.mjs';
import { WARM_GRACE_MS } from './keeper.mjs';
import { firstLine, pool } from './run.mjs';

// What one call lists at most. An answer this long may have left some out, so it is unknown.
const LIMIT = 100;
const LEASE_MS = 60_000;
const DAY = 24 * 60 * 60 * 1000;
const FIELDS = 'number,title,url,author,isDraft,updatedAt';
const OPEN_ARGS = ['pr', 'list', '--state', 'open', '--limit', String(LIMIT), '--json', `${FIELDS},headRefName`];
const SEARCH_ARGS = [
  'search', 'prs', '--review-requested=@me', '--state=open', '--limit', String(LIMIT), '--json', `${FIELDS},repository`,
];

export const eligibleRepos = (repos, config) =>
  [...repos.values()].filter((repo) => repo.origin && configProject(repo.name, config) !== null);

// An item of an open list has no `state`. A missing or unreadable `updatedAt` compares false.
export const isAbandoned = (pull, { now, abandonedDays }) =>
  (pull.state ?? 'OPEN') === 'OPEN' && now - Date.parse(pull.updatedAt) >= abandonedDays * DAY;

const withLogin = (pull) => ({ ...pull, author: pull.author?.login ?? null });
// A result that does not say its repo makes the whole answer unreadable: dropping it would read as "not asked".
const withSlug = ({ repository, ...pull }) => ({ ...withLogin(pull), slug: repository.nameWithOwner.toLowerCase() });

async function list(repo, env, args, shape) {
  const result = await gh(repo, env, args);
  if (result.missing) return { error: 'gh is not installed' };
  if (result.code === 4) return { error: 'gh is not logged in: run gh auth login' };
  if (result.code !== 0) return { error: firstLine(result.stderr) || 'gh failed' };
  try {
    return { value: JSON.parse(result.stdout).map(shape) };
  } catch {
    return { error: 'gh printed something that is not a pull request list' };
  }
}

const complete = (answer) => (answer?.value && answer.value.length < LIMIT ? answer.value : null);

const items = (repo, pulls) =>
  pulls
    .map(({ number, title, url, author, isDraft, updatedAt }) =>
      ({ repo: repo.name, number, title, url, author: author ?? null, isDraft, updatedAt }))
    .sort((a, b) => String(b.updatedAt ?? '').localeCompare(String(a.updatedAt ?? '')));

// Returns { byRepo, warnings }: byRepo maps the identity of each eligible repo among `repos` to
// { open, reviewRequested, abandoned, reviewsIgnored }. `keptWarm` and `cacheOnly` are as in `fetchPulls`.
export async function fetchProjectPulls(
  db, config, repos, { env, now = Date.now(), debug = () => {}, keptWarm = false, cacheOnly = false },
) {
  const eligible = eligibleRepos(repos, config);
  const ignored = globMatcher(config.reviewsIgnored);
  const job = (key, repo, args, shape) => () =>
    cached(db, key, {
      ttlMs: config.cache.ghSeconds * 1000,
      leaseMs: LEASE_MS,
      graceMs: keptWarm ? WARM_GRACE_MS : 0,
      cacheOnly,
      fetch: () => {
        debug(`gh ${args[0]} ${args[1]} in ${repo.path}`);
        return list(repo, env, args, shape);
      },
    });
  // The search is not about any one repo: it only needs a folder that exists to run in.
  const searchIn = eligible.find((repo) => fs.existsSync(repo.path)) ?? { path: env?.HOME ?? os.homedir() };
  const search = eligible.some((repo) => !ignored(repo.name))
    ? job('gh-reviews', searchIn, SEARCH_ARGS, withSlug)
    : () => null;
  const opens = eligible.map((repo) => job(`gh-open:${repo.identity}`, repo, OPEN_ARGS, withLogin));
  const [searched, ...listed] = await pool([search, ...opens], 6, (each) => each());

  const requests = complete(searched);
  const byRepo = new Map(
    eligible.map((repo, at) => {
      const all = complete(listed[at]);
      const open = all && items(repo, all);
      const reviewsIgnored = ignored(repo.name);
      return [repo.identity, {
        open,
        reviewRequested: reviewsIgnored || !requests || !listed[at]?.value ? null : items(repo, requests.filter((p) => p.slug === repo.slug)),
        abandoned: open && open.filter((pull) => isAbandoned(pull, { now, abandonedDays: config.abandonedDays })),
        reviewsIgnored,
      }];
    }),
  );

  // `fetchedAt: null` is "not read yet", which is no failure of gh.
  const failed = [searched, ...listed].filter((answer) => answer?.error && answer.fetchedAt !== null);
  const read = failed.flatMap((answer) => answer.last?.at ?? []);
  const since = read.length ? `, last read ${localTime(Math.min(...read))}` : '';
  const warnings = failed.length ? [`gh: project pull requests unknown (${failed[0].error})${since}`] : [];
  return { byRepo, warnings };
}
