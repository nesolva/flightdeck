// What closing a task, or one branch, would remove, and what stays and why (conventions.md, Cleanup guards). The plan
// is worked out from git, the index and the gh cache each time it is asked for; a run works it out again and does
// that, and nothing else (run.mjs).
import { createHash } from 'node:crypto';
import { buildFolders, git, measureWorktree, readRepos } from '../collect/git.mjs';
import { taskRepos } from '../collect/gh.mjs';
import { repoRows } from '../collect/signals.mjs';
import { taskBranches } from '../index/parse.mjs';
import { isWithin } from '../index/paths.mjs';
import { defaultRefs, hasOwnCommits, holds, holdsRepo, inDefault, insideRoots, isDirty, onRemote, otherIgnored, pullHolding, realRoots, refSha } from './guards.mjs';

// A session in one of these is busy: its folder and its listing stay.
const BUSY = new Set(['working', 'permission']);
// The order a run goes in: build output first, so a worktree that then fails to go has still given back its disk.
const ORDER = ['build', 'worktree', 'branch', 'remote', 'session'];

// What `reason` means, for the CLI. The app words it in Spanish from `reason`.
export const WHY = {
  'no-roots': 'no root in config.json exists',
  'outside-roots': 'outside the roots in config.json',
  'main-checkout': 'the main checkout',
  'default-branch': 'the default branch',
  'base-branch': 'the branch it merges into: its release closes it',
  gone: 'its folder is gone (git worktree prune)',
  locked: 'locked (git worktree unlock)',
  nested: 'another worktree is inside it',
  'agent-working': 'an agent is working in it',
  here: 'fdeck is running inside it',
  dirty: 'uncommitted changes',
  unpushed: 'commits that are on no remote and not in the default branch',
  'not-ignored': 'git does not ignore it',
  'ignored-repo': 'it holds an ignored git repo',
  'no-own-commits': 'it has no commits of its own yet',
  'checked-out': 'checked out in a worktree that stays',
  unmerged: 'not merged into the default branch, and no merged or closed pull request holds its tip',
  'pr-unknown': 'its pull requests are unknown: gh did not answer',
  'no-merged-pr': 'no merged pull request',
  'pushed-after-merge': 'it moved after its pull request was merged',
  'setting-off': 'turned off in config.json (cleanup)',
  'session-busy': 'the agent is still working',
};

export const sessionKey = (s) => `${s.tool}:${s.sessionId}`;

// Changes when anything the plan would touch changes, sizes aside.
function fingerprint(items) {
  const parts = items.map((i) => [i.kind, i.repo ?? null, i.path ?? null, i.name ?? null, i.sha ?? i.head ?? null,
    i.sessionId ?? null, i.ignored ?? null]);
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 32);
}

const linkedSessions = (task, roadmap, sessions) =>
  sessions.filter((s) => s.roadmap?.path === roadmap.path && s.task?.ord === task.ord && !s.probably);

// A branch a task merges into is never one of its own.
const baseBranches = (task) => new Set([task.detail?.baseBranch, ...(task.pulls ?? []).map((p) => p.baseRefName)].filter(Boolean));

// The repos a task's work can be in.
const identitiesOf = (task, roadmap, linked, repos) =>
  new Set([...taskRepos(task, roadmap, repos).map((r) => r.identity), ...linked.map((s) => s.identity)]);

// Whether a branch the task file names is in a repo's default branch and still a local branch there (as it is while
// any worktree is on it).
export async function hasMergedBranch({ task, roadmap }, { signals, env = process.env }) {
  const bases = baseBranches(task);
  const names = taskBranches(task.detail).filter((name) => !bases.has(name));
  if (!names.length) return false;
  for (const identity of identitiesOf(task, roadmap, linkedSessions(task, roadmap, signals.sessions), signals.repos)) {
    const repoPath = signals.repos.get(identity)?.path;
    if (!repoPath) continue;
    for (const name of names) {
      const sha = await refSha(repoPath, `refs/heads/${name}`, env);
      if (!sha) continue;
      const defaultBranch = await defaultBranchOf(repoPath, env);
      if (name === defaultBranch) continue;
      if (await inDefault(repoPath, sha, await defaultRefs(repoPath, defaultBranch, env), env)) return true;
    }
  }
  return false;
}

// `target`: { label, roadmap, task } for a task, or { label, branch, identity } for one branch of one repo.
// `signals`: what collectSignals returns (repos, pulls, sessions). `cwd`: where the caller runs, which never goes.
export async function planClose(target, { db, config, signals, env = process.env, cwd = process.cwd() }) {
  const roots = realRoots(config);
  const items = [];
  const kept = [];
  const keep = (entry, reason) => kept.push({ ...entry, reason, why: WHY[reason] });
  const { task, roadmap } = target;

  const linked = task ? linkedSessions(task, roadmap, signals.sessions) : [];
  const bases = task ? baseBranches(task) : new Set();
  // The branch the task names, the one its Result says the worker used, or one its pull requests came from. A branch
  // it merges into is never one of them.
  const own = task ? [...taskBranches(task.detail), ...(task.pulls ?? []).map((p) => p.headRefName)] : [target.branch];
  const named = new Set(own.filter((name) => name && !bases.has(name)));
  const identities = task ? identitiesOf(task, roadmap, linked, signals.repos) : new Set([target.identity]);
  const rows = repoRows(db).filter((row) => identities.has(row.identity));
  // Every repo is read, then judged against the roots here, so that nothing outside them is ever a candidate.
  const repos = await readRepos(rows, { env, roots: [], branches: false });

  for (const repo of repos) {
    const known = signals.repos.get(repo.identity);
    const gh = signals.pulls.get(repo.identity);
    const pulls = gh?.pulls ?? null;
    const unknownPulls = !pulls && Boolean(known?.origin);
    const main = repo.worktrees.find((w) => w.main);
    const defaultBranch = await defaultBranchOf(repo.path, env);
    const defaults = await defaultRefs(repo.path, defaultBranch, env);
    const inside = roots.length > 0 && insideRoots(roots, main?.path ?? repo.path);
    const bounds = () => (!roots.length ? 'no-roots' : !inside ? 'outside-roots' : null);
    const paths = repo.worktrees.map((w) => w.path);
    const going = new Set();
    // Plus the branch of a linked session that ran in a worktree of its own (not the main checkout's branch).
    const names = new Set([...named, ...linked.filter((s) => s.branch && !bases.has(s.branch) &&
      repo.worktrees.some((w) => !w.main && w.branch === s.branch && holds(w.path, s.cwd))).map((s) => s.branch)]);

    const wanted = repo.worktrees.filter((w) =>
      (w.branch && names.has(w.branch) && w.branch !== defaultBranch) ||
      (!w.main && linked.some((s) => holds(w.path, s.cwd))));
    for (const w of wanted) {
      const entry = { kind: 'worktree', repo: repo.name, path: w.path, branch: w.branch };
      let reason = bounds() ?? (!insideRoots(roots, w.path) && !w.prunable ? 'outside-roots' : null);
      if (!reason) {
        if (w.main) reason = 'main-checkout';
        else if (bases.has(w.branch)) reason = 'base-branch';
        else if (w.prunable) reason = 'gone';
        else if (w.locked) reason = 'locked';
        else if (paths.some((other) => other !== w.path && isWithin(w.path, other))) reason = 'nested';
        else if (signals.sessions.some((s) => BUSY.has(s.state) && holds(w.path, s.cwd))) reason = 'agent-working';
        else if (holds(w.path, cwd)) reason = 'here';
      }
      if (!reason) {
        const { unignored } = await buildFolders(w.path, { buildDirs: config.buildDirs, worktrees: paths, env });
        unignored.forEach((dir) => keep({ kind: 'build', repo: repo.name, path: dir, worktree: w.path }, 'not-ignored'));
        if (await isDirty(w.path, env)) reason = 'dirty';
      }
      if (!reason && w.head) {
        const safe = (await onRemote(repo.path, w.head, env)) || (await inDefault(repo.path, w.head, defaults, env)) ||
          (pulls && (await pullHolding(repo.path, w.head, pulls.filter((p) => p.headRefName === w.branch), ['MERGED', 'CLOSED'], env)));
        if (!safe) reason = 'unpushed';
      }
      // Everything on a branch just made at the default branch's tip is "merged": it still has no work to clean up after.
      if (!reason && w.branch && w.head && !(await hasOwnCommits(repo.path, w.branch, w.head, defaults, env))) reason = 'no-own-commits';
      const ignored = reason ? [] : await otherIgnored(w.path, config.buildDirs, env);
      if (!reason && holdsRepo(w.path, ignored)) reason = 'ignored-repo';
      if (reason) {
        keep(entry, reason);
        continue;
      }
      const size = await measureWorktree(w.path, { buildDirs: config.buildDirs, worktrees: paths, env });
      size.build.forEach((b) => items.push({ kind: 'build', repo: repo.name, path: b.path, worktree: w.path, bytes: b.bytes }));
      items.push({ ...entry, head: w.head, mainPath: main.path, ignored, bytes: Math.max(0, size.bytes - size.buildBytes) });
      going.add(w.path);
    }

    for (const name of names) {
      if (name === defaultBranch) {
        if (!task) keep({ kind: 'branch', repo: repo.name, name }, 'default-branch');
        continue;
      }
      const sha = await refSha(repo.path, `refs/heads/${name}`, env);
      if (sha) {
        const entry = { kind: 'branch', repo: repo.name, name, sha };
        const holder = repo.worktrees.find((w) => w.branch === name && !going.has(w.path));
        let reason = bounds() ?? (holder ? (holder.main ? 'main-checkout' : 'checked-out') : null);
        let pr = null;
        if (!reason && !(await inDefault(repo.path, sha, defaults, env))) {
          pr = pulls && (await pullHolding(repo.path, sha, pulls.filter((p) => p.headRefName === name), ['MERGED', 'CLOSED'], env));
          if (!pr) reason = unknownPulls ? 'pr-unknown' : 'unmerged';
        }
        if (reason) keep(entry, reason);
        else items.push({ ...entry, path: repo.path, pr: pr ? { number: pr.number, state: pr.state } : null });
      }
      const remote = await refSha(repo.path, `refs/remotes/origin/${name}`, env);
      if (remote) {
        const entry = { kind: 'remote', repo: repo.name, name: `origin/${name}`, branch: name, sha: remote };
        const merged = (pulls ?? []).filter((p) => p.headRefName === name && p.state === 'MERGED');
        const exact = merged.find((p) => p.headRefOid === remote);
        let reason = bounds();
        if (!reason && !config.cleanup.deleteRemoteBranch) reason = 'setting-off';
        else if (!reason && !pulls) reason = 'pr-unknown';
        else if (!reason && !exact) reason = merged.length ? 'pushed-after-merge' : 'no-merged-pr';
        if (reason) keep(entry, reason);
        else items.push({ ...entry, path: repo.path, pr: { number: exact.number, state: exact.state } });
      }
    }

    for (const name of bases) {
      if (name === defaultBranch) continue;
      if ((await refSha(repo.path, `refs/heads/${name}`, env)) || (await refSha(repo.path, `refs/remotes/origin/${name}`, env))) {
        keep({ kind: 'branch', repo: repo.name, name }, 'base-branch');
      }
    }
  }

  // The task's own sessions, and any other that ran in a worktree that goes.
  const worktrees = items.filter((i) => i.kind === 'worktree').map((i) => i.path);
  const sessions = new Map(linked.map((s) => [sessionKey(s), s]));
  signals.sessions.filter((s) => worktrees.some((p) => holds(p, s.cwd))).forEach((s) => sessions.set(sessionKey(s), s));
  for (const s of sessions.values()) {
    const entry = { kind: 'session', tool: s.tool, sessionId: s.sessionId, title: s.title ?? null, state: s.state };
    if (!config.cleanup.hideSession) keep(entry, 'setting-off');
    else if (BUSY.has(s.state)) keep(entry, 'session-busy');
    else items.push(entry);
  }

  items.sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind));
  for (const item of items) item.bytes ??= 0;
  return {
    label: target.label,
    items,
    kept,
    bytes: items.reduce((sum, item) => sum + item.bytes, 0),
    fingerprint: fingerprint(items),
  };
}

// What origin/HEAD points at, else main, else master (as git.mjs reads it).
async function defaultBranchOf(repoPath, env) {
  const pointed = await git(repoPath, ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'], { env });
  if (pointed.ok && pointed.out.trim()) return pointed.out.trim().replace(/^origin\//, '');
  for (const name of ['main', 'master']) if ((await defaultRefs(repoPath, name, env)).length) return name;
  return null;
}
