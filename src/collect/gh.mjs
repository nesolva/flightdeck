// Pull requests, through `gh pr list` (recon Q5): one call per repo with a live roadmap, cached. Only the last 100
// are listed, so a pull request that is not there is unknown, never "not merged".
import { taskBranches } from '../index/parse.mjs';
import { cached, peek } from './cache.mjs';
import { WARM_GRACE_MS } from './keeper.mjs';
import { firstLine, pool, run } from './run.mjs';

export const PR_LIMIT = 100;
const FIELDS =
  'number,title,body,headRefName,headRefOid,baseRefName,state,isDraft,mergedAt,updatedAt,url,reviewDecision,statusCheckRollup';
const FAILING = new Set(['FAILURE', 'TIMED_OUT', 'STARTUP_FAILURE', 'ACTION_REQUIRED', 'ERROR']);
const PASSING = new Set(['SUCCESS', 'NEUTRAL', 'SKIPPED']);
const CLOSED_ROWS = new Set(['merged', 'dropped', 'cancelled']);
const DAY = 24 * 60 * 60 * 1000;

export const hasOpenRows = (roadmap) => roadmap.tasks.some((task) => !CLOSED_ROWS.has(task.status));

// Rows all merged still count for a while: the release pull request outlives them.
export const isLive = (roadmap, { now, doneHiddenDays }) =>
  !roadmap.error && (hasOpenRows(roadmap) || now - roadmap.updated < doneHiddenDays * DAY);

// The rollup mixes check runs (`conclusion`) and commit statuses (`state`). Only the latest of each name counts.
export function summarizeChecks(rollup) {
  const latest = new Map();
  for (const check of rollup ?? []) {
    const name = check.name ?? check.context ?? '?';
    const key = `${check.workflowName ?? ''}\0${name}`;
    const before = latest.get(key);
    if (!before || String(check.startedAt ?? '') >= String(before.startedAt ?? '')) latest.set(key, { ...check, name });
  }
  const summary = { passed: 0, pending: 0, failing: [] };
  for (const check of latest.values()) {
    const result = check.conclusion || check.state;
    if (FAILING.has(result)) summary.failing.push(check.name);
    else if (PASSING.has(result)) summary.passed += 1;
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

async function listPulls(repo, env) {
  const result = await run('gh', ['pr', 'list', '--state', 'all', '--limit', String(PR_LIMIT), '--json', FIELDS], {
    cwd: repo.path,
    env: { ...env, GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1' },
  });
  if (result.missing) return { error: 'gh is not installed' };
  if (result.code === 4) return { error: 'gh is not logged in: run gh auth login' };
  if (result.code !== 0) return { error: firstLine(result.stderr) || 'gh failed' };
  try {
    return {
      value: JSON.parse(result.stdout).map(({ statusCheckRollup, ...pull }) => ({
        ...pull,
        checks: summarizeChecks(statusCheckRollup),
      })),
    };
  } catch {
    return { error: 'gh printed something that is not a pull request list' };
  }
}

// Returns a Map of identity to { repo, pulls, truncated, error }. `pulls: null` means unknown.
export async function fetchPulls(db, config, targets, { env, debug = () => {}, keptWarm = false, cacheOnly = false }) {
  const results = await pool(targets, 6, async (repo) => {
    // Without a remote there is nothing to ask about.
    if (!repo.origin) return { repo, pulls: null, truncated: false, error: null };
    const { value, error } = await cached(db, `gh:${repo.identity}`, {
      ttlMs: config.cache.ghSeconds * 1000,
      graceMs: keptWarm ? WARM_GRACE_MS : 0,
      cacheOnly,
      fetch: () => {
        debug(`gh pr list in ${repo.path}`);
        return listPulls(repo, env);
      },
    });
    return { repo, pulls: value, truncated: (value?.length ?? 0) >= PR_LIMIT, error };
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
function pullsOfTask(task, repos, all, data) {
  const references = task.prs.map((pr) => prReference(pr.url) ?? prReference(pr.label)).filter(Boolean);
  if (references.length) return { pulls: references.map((ref) => resolve(ref, repos, all, data)), prKnown: true };
  const branches = taskBranches(task.detail);
  const base = task.detail?.baseBranch;
  const found = repos.flatMap((repo) =>
    (data.get(repo.identity)?.pulls ?? [])
      .filter((p) => branches.includes(p.headRefName) && (!base || p.baseRefName === base))
      .map((p) => asPull(p, repo)),
  );
  const complete = repos.length > 0 && repos.every((r) => data.get(r.identity)?.pulls && !data.get(r.identity).truncated);
  return { pulls: found.sort(newestOpenFirst).slice(0, 1), prKnown: found.length > 0 || complete };
}

// Adds the open pull request a linked session found to its task. The one from `data` is taken, since it carries what
// the collectors added to it.
export function addSessionPull(task, session, all, data) {
  const repo = all.get(session.identity);
  const pull = data.get(session.identity)?.pulls?.find((p) => p.url === session.pull.url);
  if (!repo || !pull) return;
  if (!task.pulls.some((each) => each.url === pull.url)) task.pulls.push(asPull(pull, repo));
  task.prKnown = true;
}

// Adds `task.pulls`, `task.prKnown` and `roadmap.releasePulls`.
export function attachPulls(roadmap, all, data) {
  const involved = new Map();
  for (const task of roadmap.tasks) {
    const repos = taskRepos(task, roadmap, all);
    repos.forEach((repo) => involved.set(repo.identity, repo));
    Object.assign(task, pullsOfTask(task, repos, all, data));
  }
  const own = all.get(roadmap.identity);
  if (own) involved.set(own.identity, own);
  const releases = new Map();
  const keep = (pull) => pull.url && releases.set(pull.url, pull);
  for (const comment of roadmap.releases) {
    const heads = new Set(comment.match(RELEASE_HEAD) ?? []);
    for (const repo of involved.values()) {
      (data.get(repo.identity)?.pulls ?? []).filter((p) => heads.has(p.headRefName)).forEach((p) => keep(asPull(p, repo)));
    }
    for (const text of comment.match(PR_IN_TEXT) ?? []) {
      keep(resolve(prReference(text), own ? [own] : [], all, data));
    }
  }
  roadmap.releasePulls = [...releases.values()];
}
