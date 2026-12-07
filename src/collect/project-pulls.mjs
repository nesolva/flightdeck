// The open pull requests of the repos a configured project places: who wrote each, which ask the user for a review and
// which are abandoned. One `gh pr list --state open` per repo, and one `gh search` per project (more when its repo
// names do not fit one query) for the review requests of its repos, each cached. What gh did not answer is null: unknown, never an empty list.
import { createHash } from 'node:crypto';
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
// GitHub cuts a search query at 256 characters: the repos of one search stay well under it.
const QUERY_CHARS = 180;
const DAY = 24 * 60 * 60 * 1000;
const FIELDS = 'number,title,url,author,isDraft,updatedAt';
const OPEN_ARGS = ['pr', 'list', '--state', 'open', '--limit', String(LIMIT), '--json', `${FIELDS},headRefName`];
const SEARCH_ARGS = [
  'search', 'prs', '--review-requested=@me', '--state=open', '--limit', String(LIMIT), '--json', `${FIELDS},repository`,
];

// The repos a review search asks for, as `owner/name`, grouped by project and cut into batches that fit one query. The
// 100-result cap then applies to a batch, not to everything the user was ever asked to review.
export function reviewBatches(eligible, ignored, config) {
  const byProject = new Map();
  for (const repo of eligible) {
    if (ignored(repo.name) || !repo.slug) continue;
    const project = configProject(repo.name, config);
    byProject.set(project, [...(byProject.get(project) ?? []), repo.slug]);
  }
  const batches = [];
  for (const slugs of byProject.values()) {
    let batch = [];
    for (const slug of [...new Set(slugs)].sort()) {
      if (batch.length && [...batch, slug].join(' ').length > QUERY_CHARS) {
        batches.push(batch);
        batch = [];
      }
      batch.push(slug);
    }
    batches.push(batch);
  }
  return batches;
}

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
  const batches = reviewBatches(eligible, ignored, config);
  const searches = batches.map((slugs) => {
    const key = createHash('sha1').update(slugs.join(' ')).digest('hex').slice(0, 16);
    return job(`gh-reviews:${key}`, searchIn, [...SEARCH_ARGS, ...slugs.flatMap((slug) => ['--repo', slug])], withSlug);
  });
  const opens = eligible.map((repo) => job(`gh-open:${repo.identity}`, repo, OPEN_ARGS, withLogin));
  const answers = await pool([...searches, ...opens], 6, (each) => each());
  const searched = answers.slice(0, searches.length);
  const listed = answers.slice(searches.length);
  // A batch that gh did not answer, or answered to its limit, leaves only its own repos unknown.
  const requestsOf = new Map(batches.flatMap((slugs, at) => slugs.map((slug) => [slug, complete(searched[at])])));

  const byRepo = new Map(
    eligible.map((repo, at) => {
      const all = complete(listed[at]);
      const open = all && items(repo, all);
      const reviewsIgnored = ignored(repo.name);
      const requests = requestsOf.get(repo.slug) ?? null;
      return [repo.identity, {
        open,
        reviewRequested: reviewsIgnored || !requests || !listed[at]?.value ? null : items(repo, requests.filter((p) => p.slug === repo.slug)),
        abandoned: open && open.filter((pull) => isAbandoned(pull, { now, abandonedDays: config.abandonedDays })),
        reviewsIgnored,
      }];
    }),
  );

  // `fetchedAt: null` is "not read yet", which is no failure of gh.
  const failed = [...searched, ...listed].filter((answer) => answer?.error && answer.fetchedAt !== null);
  const read = failed.flatMap((answer) => answer.last?.at ?? []);
  const since = read.length ? `, last read ${localTime(Math.min(...read))}` : '';
  const warnings = failed.length ? [`gh: project pull requests unknown (${failed[0].error})${since}`] : [];
  return { byRepo, warnings };
}
