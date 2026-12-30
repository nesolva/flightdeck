// Pull requests, through `gh pr list`: one call per repo with a live roadmap, cached. Only the last 100
// are listed, so a pull request that is not there is unknown, never "not merged".
import { branchTips, defaultBranchOf } from '../index/git.mjs';
import { CLOSED, taskBranches } from '../index/parse.mjs';
import { cached, peek } from './cache.mjs';
import { WARM_GRACE_MS } from './keeper.mjs';
import { firstLine, pool, run } from './run.mjs';

export const PR_LIMIT = 100;
const FIELDS =
  'number,title,body,headRefName,headRefOid,baseRefName,state,isDraft,mergedAt,updatedAt,url,reviewDecision,statusCheckRollup,author';
const FAILING = new Set(['FAILURE', 'TIMED_OUT', 'STARTUP_FAILURE', 'ACTION_REQUIRED', 'ERROR']);
const PASSING = new Set(['SUCCESS', 'NEUTRAL', 'SKIPPED']);
const DAY = 24 * 60 * 60 * 1000;
// A failed check this quick may never have started. Its run's jobs say so, one call per run, kept long.
const QUICK_MS = 10_000;
const MAX_RUN_CALLS = 10;
const JOBS_TTL_MS = 30 * DAY;
// `gh pr list` plus those calls, five at a time and each cut off at 15s, outlive the usual lease.
const LEASE_MS = 60_000;
const JOB_URL = /\/([\w.-]+\/[\w.-]+)\/actions\/runs\/(\d+)\/job\/(\d+)/;

export const hasOpenRows = (roadmap) => roadmap.tasks.some((task) => !CLOSED.has(task.status));

// Rows all merged still count for a while: the release pull request outlives them.
export const isLive = (roadmap, { now, doneHiddenDays }) =>
  !roadmap.error && (hasOpenRows(roadmap) || now - roadmap.updated < doneHiddenDays * DAY);

// The rollup mixes check runs (`conclusion`) and commit statuses (`state`). Only the latest of each name counts.
function latestChecks(rollup) {
  const latest = new Map();
  for (const check of rollup ?? []) {
    const name = check.name ?? check.context ?? '?';
    const key = `${check.workflowName ?? ''}\0${name}`;
    const before = latest.get(key);
    if (!before || String(check.startedAt ?? '') >= String(before.startedAt ?? '')) latest.set(key, { ...check, name });
  }
  return [...latest.values()];
}

const resultOf = (check) => check.conclusion || check.state;

// `notStarted`: the ids of the jobs confirmed to have run no step. Their checks did not fail anything.
export function summarizeChecks(rollup, notStarted = new Set()) {
  const summary = { passed: 0, pending: 0, failing: [], notStarted: [] };
  for (const check of latestChecks(rollup)) {
    const result = resultOf(check);
    if (FAILING.has(result)) {
      summary[notStarted.has(JOB_URL.exec(check.detailsUrl ?? '')?.[3]) ? 'notStarted' : 'failing'].push(check.name);
    } else if (PASSING.has(result)) summary.passed += 1;
    else if (result !== 'CANCELLED') summary.pending += 1;
  }
  return summary;
}

export const slugOf = (origin) => (origin ? origin.split('/').slice(-2).join('/').toLowerCase() : null);

// One entry per repo identity, from its main checkout when there is one.
export function reposByIdentity(rows) {
  const found = new Map();
  for (const row of [...rows].sort((a, b) => b.main - a.main || a.path.length - b.path.length)) {
    if (!found.has(row.identity)) {
      found.set(row.identity, { identity: row.identity, name: row.name, path: row.path, origin: row.origin, slug: slugOf(row.origin) });
    }
  }
  return found;
}

// The repos a task's row names in its Repo column, or the roadmap's own when it names none. Names that match no
// indexed repo give none: guessing could show another repo's pull request.
export function taskRepos(task, roadmap, repos) {
  const named = String(task.repo ?? '').toLowerCase().split(/[\s,+&·`*]+/).filter(Boolean);
  const matches = [...repos.values()].filter((r) => named.includes(r.name.toLowerCase()) || (r.slug && named.includes(r.slug)));
  if (named.length) return matches;
  const own = repos.get(roadmap.identity);
  return own ? [own] : [];
}

export function ghTargets(roadmaps, repos, options) {
  const targets = new Map();
  for (const roadmap of roadmaps.filter((r) => isLive(r, options))) {
    const own = repos.get(roadmap.identity);
    for (const repo of [own, ...roadmap.tasks.flatMap((task) => taskRepos(task, roadmap, repos))]) {
      if (repo) targets.set(repo.identity, repo);
    }
  }
  return [...targets.values()];
}

export const gh = (repo, env, args) =>
  run('gh', args, { cwd: repo.path, env: { ...env, GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1' } });

// The run and job of a failed check that took so little that it may not have started, in this repo only.
function quickFailure(check, slug) {
  const url = JOB_URL.exec(check.detailsUrl ?? '');
  if (!url || url[1].toLowerCase() !== slug || !FAILING.has(resultOf(check))) return null;
  return Date.parse(check.completedAt) - Date.parse(check.startedAt) <= QUICK_MS ? { run: url[2], job: url[3] } : null;
}

// Which of these jobs of a run have no step at all.
async function steplessJobs(repo, runId, jobs, env) {
  const result = await gh(repo, env, ['api', `repos/{owner}/{repo}/actions/runs/${runId}/jobs?per_page=100`]);
  if (result.code !== 0) return { error: firstLine(result.stderr) || 'gh failed' };
  try {
    const listed = JSON.parse(result.stdout).jobs;
    const stepless = (id) =>
      listed.some((j) => String(j.id) === id && j.status === 'completed' && Array.isArray(j.steps) && j.steps.length === 0);
    return { value: jobs.filter(stepless) };
  } catch {
    return { error: 'gh printed something that is not a job list' };
  }
}

// The jobs of open pull requests confirmed to have never started. Without a confirmation a check stays failing. An
// answer already kept costs no call, so it is never crowded out by the limit on calls.
async function neverStartedJobs(db, repo, pulls, { env, debug, errorTtlMs }) {
  const runs = new Map();
  for (const pull of pulls.filter((each) => each.state === 'OPEN')) {
    for (const check of latestChecks(pull.statusCheckRollup)) {
      const found = quickFailure(check, repo.slug);
      if (found) runs.set(found.run, (runs.get(found.run) ?? new Set()).add(found.job));
    }
  }
  const kept = (key) => {
    const found = peek(db, key);
    return Boolean(found) && Date.now() - found.fetchedAt < (found.error === null ? JOBS_TTL_MS : errorTtlMs);
  };
  let calls = MAX_RUN_CALLS;
  // The jobs are part of the key: a re-run, or one more job failing later, is a question not asked yet.
  const asked = [...runs]
    .map(([runId, set]) => {
      const jobs = [...set].sort();
      return { runId, jobs, key: `gh-jobs:${repo.identity}:${runId}:${jobs.join(',')}` };
    })
    .filter(({ key }) => kept(key) || calls-- > 0);
  const confirmed = new Set();
  await pool(asked, 5, async ({ runId, jobs, key }) => {
    const { value } = await cached(db, key, {
      ttlMs: JOBS_TTL_MS,
      errorTtlMs,
      fetch: () => {
        debug(`gh api for run ${runId} in ${repo.path}`);
        return steplessJobs(repo, runId, jobs, env);
      },
    });
    value?.forEach((job) => confirmed.add(job));
  });
  return confirmed;
}

async function listPulls(db, repo, options) {
  const result = await gh(repo, options.env,
    ['pr', 'list', '--state', 'all', '--limit', String(PR_LIMIT), '--json', FIELDS]);
  if (result.missing) return { error: 'gh is not installed' };
  if (result.code === 4) return { error: 'gh is not logged in: run gh auth login' };
  if (result.code !== 0) return { error: firstLine(result.stderr) || 'gh failed' };
  try {
    const listed = JSON.parse(result.stdout);
    const notStarted = await neverStartedJobs(db, repo, listed, options);
    return {
      value: listed.map(({ statusCheckRollup, ...pull }) => ({
        ...pull,
        author: pull.author?.login ?? null,
        checks: summarizeChecks(statusCheckRollup, notStarted),
      })),
    };
  } catch {
    return { error: 'gh printed something that is not a pull request list' };
  }
}

// Returns a Map of identity to { repo, pulls, truncated, error, stale }. `pulls: null` means unknown. `stale` is
// { pulls, at }, the last list gh gave before the error: to show with its time, never to decide anything.
export async function fetchPulls(db, config, targets, { env, debug = () => {}, keptWarm = false, cacheOnly = false }) {
  const results = await pool(targets, 6, async (repo) => {
    // Without a remote there is nothing to ask about.
    if (!repo.origin) return { repo, pulls: null, truncated: false, error: null, stale: null };
    const ttlMs = config.cache.ghSeconds * 1000;
    const { value, error, last } = await cached(db, `gh:${repo.identity}`, {
      ttlMs,
      leaseMs: LEASE_MS,
      graceMs: keptWarm ? WARM_GRACE_MS : 0,
      cacheOnly,
      fetch: () => {
        debug(`gh pr list in ${repo.path}`);
        return listPulls(db, repo, { env, debug, errorTtlMs: ttlMs });
      },
    });
    const stale = last ? { pulls: last.value, at: last.at } : null;
    return { repo, pulls: value, truncated: (value?.length ?? 0) >= PR_LIMIT, error, stale };
  });
  return new Map(results.map((result) => [result.repo.identity, result]));
}

// What the cache holds for a repo, without calling anything: linking rule 2 reads open pulls from here.
export const cachedOpenPulls = (db, identity) =>
  (peek(db, `gh:${identity}`)?.value ?? []).filter((pull) => pull.state === 'OPEN');

const PR_URL = /\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)/;
const PR_LABEL = /^(?:([\w.-]+\/[\w.-]+))?#(\d+)$/;
const PR_IN_TEXT = /\/[\w.-]+\/[\w.-]+\/pull\/\d+|(?:[\w.-]+\/[\w.-]+)?#\d+/g;
const RELEASE_HEAD = /(?<![\w/-])release\/[\w./-]*\w/g;

function prReference(text) {
  const url = PR_URL.exec(text ?? '');
  if (url) return { slug: url[1].toLowerCase(), number: Number(url[2]) };
  const label = PR_LABEL.exec(text ?? '');
  return label ? { slug: label[1]?.toLowerCase() ?? null, number: Number(label[2]) } : null;
}

const asPull = (pull, repo) => ({ ...pull, repo: repo.name, identity: repo.identity });

// A reference with no `owner/name` belongs to the repos given.
function resolve(reference, repos, all, data) {
  const where = reference.slug ? [...all.values()].filter((r) => r.slug === reference.slug) : repos;
  for (const repo of where) {
    const pull = data.get(repo.identity)?.pulls?.find((p) => p.number === reference.number);
    if (pull) return asPull(pull, repo);
  }
  return { number: reference.number, state: 'UNKNOWN', repo: where[0]?.name ?? reference.slug };
}

const newestOpenFirst = (a, b) =>
  (b.state === 'OPEN') - (a.state === 'OPEN') || String(b.updatedAt).localeCompare(String(a.updatedAt));

// The pull requests of one task: those its PR column names, else the one from a branch its task file names. `prKnown`
// is false when the data cannot say there is none.
function pullsOfTask(task, repos, all, data, tipsOf) {
  const references = task.prs.map((pr) => prReference(pr.url) ?? prReference(pr.label)).filter(Boolean);
  if (references.length) return { pulls: references.map((ref) => resolve(ref, repos, all, data)), prKnown: true, incomplete: false };
  const branches = taskBranches(task.detail);
  const base = task.detail?.baseBranch;
  const listed = repos
    .flatMap((repo) =>
      (data.get(repo.identity)?.pulls ?? []).filter((p) => branches.includes(p.headRefName)).map((p) => asPull(p, repo)))
    .sort(newestOpenFirst);
  let found = listed.filter((p) => !base || p.baseRefName === base);
  // Work done straight on its base branch has no pull request into it: the one that takes that branch on carries it. Only
  // for a row that says its work is there, since the branch is not that row's alone, and only when the newest one is
  // merged: until then it is the roadmap's release and says nothing about the row. Nor does one the branch has moved on
  // from: the row may be of a later phase.
  if (!found.length && task.status === 'integrated') {
    const onward = listed.filter((p) => p.headRefName === base);
    const [newest] = onward;
    if (newest?.state === 'MERGED' && tipsOf(all.get(newest.identity), base).every((tip) => tip === newest.headRefOid)) found = onward;
  }
  const complete = repos.length > 0 && repos.every((r) => data.get(r.identity)?.pulls && !data.get(r.identity).truncated);
  // `incomplete`: a repo that could not be read, or whose list was cut with nothing of the branch in it, may hold an
  // open pull request for the branch.
  const unsure = ({ identity }) => {
    const each = data.get(identity);
    return !each?.pulls || (each.truncated && !found.some((pull) => pull.identity === identity));
  };
  return {
    pulls: found.slice(0, 1), prKnown: found.length > 0 || complete, incomplete: repos.some(unsure),
  };
}

// Adds the open pull request a linked session found to its task. The one from `data` is taken, since it carries what
// the collectors added to it.
export function addSessionPull(task, session, all, data) {
  const repo = all.get(session.identity);
  const pull = data.get(session.identity)?.pulls?.find((p) => p.url === session.pull.url);
  if (!repo || !pull) return;
  // `viaSession`: the row does not name it, so it says nothing about the row. It is not part of any output.
  if (!task.pulls.some((each) => each.url === pull.url)) task.pulls.push({ ...asPull(pull, repo), viaSession: true });
  task.prKnown = true;
}

// The pull requests a roadmap's release comments name, by branch or by number.
function releasePullsOf(roadmap, own, involved, all, data) {
  const releases = new Map();
  const keep = (pull) => pull.url && releases.set(pull.url, pull);
  for (const comment of roadmap.releases) {
    const heads = new Set(comment.match(RELEASE_HEAD) ?? []);
    for (const repo of involved) {
      (data.get(repo.identity)?.pulls ?? []).filter((p) => heads.has(p.headRefName)).forEach((p) => keep(asPull(p, repo)));
    }
    for (const text of comment.match(PR_IN_TEXT) ?? []) {
      keep(resolve(prReference(text), own ? [own] : [], all, data));
    }
  }
  return [...releases.values()];
}

// Whether a merged pull request reached its repo's default branch: merged into it, or into a branch (a release
// branch) that a later merged pull request carried there. Without the default branch's name it is unknown.
function landed(pull, pulls, trunk, hops = 0) {
  if (pull.state !== 'MERGED' || !trunk) return null;
  if (pull.baseRefName === trunk) return true;
  const carriers = pulls.filter((next) =>
    next.state === 'MERGED' && next.headRefName === pull.baseRefName && String(next.mergedAt) >= String(pull.mergedAt));
  return hops < 3 && carriers.some((next) => landed(next, pulls, trunk, hops + 1) === true);
}

// Adds `task.pulls`, `task.prKnown` and `roadmap.releasePulls`, and apart from them `task.stalePulls` and
// `roadmap.staleReleasePulls`: the same look-ups in what gh last said of the repos it fails for now, each with
// `asOf`. Only for showing: whatever decides something reads the first ones, where those repos are unknown.
export function attachPulls(roadmap, all, data, {
  trunkOf = (repo) => defaultBranchOf(repo.path), tipsOf = (repo, branch) => branchTips(repo.path, branch),
} = {}) {
  const old = new Map(
    [...data].filter(([, each]) => each.error && each.stale).map(([identity, each]) => [identity, { pulls: each.stale.pulls }]),
  );
  // A pull request number gh did not list resolves to a placeholder with no identity, which this drops.
  const dated = (pulls) =>
    pulls
      .filter((pull) => old.has(pull.identity))
      .map((pull) => ({ ...pull, asOf: new Date(data.get(pull.identity).stale.at).toISOString() }));
  const involved = new Map();
  const known = new Map();
  const trunks = (identity) => {
    if (!known.has(identity)) known.set(identity, all.get(identity)?.path ? trunkOf(all.get(identity)) : null);
    return known.get(identity);
  };
  for (const task of roadmap.tasks) {
    const repos = taskRepos(task, roadmap, all);
    repos.forEach((repo) => involved.set(repo.identity, repo));
    const { incomplete, ...found } = pullsOfTask(task, repos, all, data, tipsOf);
    Object.assign(task, found);
    // `landed` is a mark for `landedByPull`, and part of no output.
    for (const pull of task.pulls.filter((each) => each.identity)) {
      const value = landed(pull, data.get(pull.identity)?.pulls ?? [], trunks(pull.identity));
      Object.defineProperty(pull, 'landed', { value, writable: true, configurable: true, enumerable: false });
    }
    // `conflictOf` says nothing of a merge then. A mark on the task, not a pull, and part of no output.
    Object.defineProperty(task, 'pullsIncomplete', { value: incomplete, writable: true, configurable: true, enumerable: false });
    task.stalePulls = dated(pullsOfTask(task, repos, all, old, tipsOf).pulls);
  }
  const own = all.get(roadmap.identity);
  if (own) involved.set(own.identity, own);
  roadmap.releasePulls = releasePullsOf(roadmap, own, [...involved.values()], all, data);
  roadmap.staleReleasePulls = dated(releasePullsOf(roadmap, own, [...involved.values()], all, old));
}
