// The checks that decide what a close may touch. Each one asks git live; nothing is cached.
import fs from 'node:fs';
import path from 'node:path';
import { git } from '../collect/git.mjs';
import { expandHome } from '../index/config.mjs';
import { isWithin } from '../index/paths.mjs';

export function realPath(target) {
  try {
    return fs.realpathSync(target);
  } catch {
    return null;
  }
}

// The configured roots that exist, by real path. Only config.json bounds what may be deleted: `--root` never widens it.
export const realRoots = (config) => config.roots.map((root) => realPath(path.resolve(expandHome(root)))).filter(Boolean);

// Inside a root once every symlink on the way is followed. A path that is not there is not inside.
export function insideRoots(roots, target) {
  const real = realPath(target);
  return Boolean(real) && roots.some((root) => isWithin(root, real));
}

// Same folder or below it, by the path as written or by its real path.
export function holds(folder, target) {
  if (!target) return false;
  if (isWithin(folder, target)) return true;
  const [a, b] = [realPath(folder), realPath(target)];
  return Boolean(a && b) && isWithin(a, b);
}

// Anything `git status` shows, untracked files included. A status that cannot be read counts as dirty.
export async function isDirty(worktree, env) {
  const status = await git(worktree, ['status', '--porcelain=v1', '--untracked-files=normal', '--ignore-submodules=none'],
    { env, timeout: SLOW_MS });
  return !status.ok || status.out.trim() !== '';
}

// Ignored files and folders other than build output: they go with the worktree (a local .env, a .venv), so the plan
// names them. Top-level entries, as git collapses them.
export async function otherIgnored(worktree, buildDirs, env) {
  const listed = await git(worktree, ['ls-files', '-z', '--others', '--ignored', '--exclude-standard', '--directory'], { env, timeout: SLOW_MS });
  const names = new Set(listed.out.split('\0').filter(Boolean).map((p) => p.replace(/\/$/, '').split('/')[0]));
  return [...names].filter((name) => !buildDirs.includes(name)).sort();
}

// Whether the branch has commits of its own: some that the default branch lacks, or a reflog that shows a commit made
// on it (a branch fast-forwarded into the default branch kept the commits it was given). A branch that was just made
// at the default branch's tip, or only brought up to date with it (a fast-forward merge or pull), has neither. A reflog
// that is missing or cannot be read counts as no commits.
export async function hasOwnCommits(repoPath, branch, tip, defaults, env) {
  for (const ref of defaults) {
    const count = await git(repoPath, ['rev-list', '--count', `${ref}..${tip}`], { env, timeout: SLOW_MS });
    if (!count.ok || count.out.trim() !== '0') return count.ok;
  }
  const log = await git(repoPath, ['reflog', 'show', '--format=%gs', `refs/heads/${branch}`, '--'], { env, timeout: SLOW_MS });
  return log.ok && log.out.split('\n').some((subject) => /^(commit|cherry-pick|revert)\b/.test(subject.trim()));
}

// Whether an ignored entry of the worktree holds a git repo of its own (a nested clone left in an ignored folder):
// its history may exist nowhere else. Looks a few folders down, and never follows a link. Too many folders to look
// through counts as holding one.
const REPO_DEPTH = 3;
const REPO_FOLDERS = 20_000;
export function holdsRepo(worktree, names) {
  let seen = 0;
  const look = (dir, depth) => {
    if (seen++ > REPO_FOLDERS) return true;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return false;
    }
    if (entries.some((e) => e.name === '.git')) return true;
    return depth < REPO_DEPTH && entries.some((e) => e.isDirectory() && look(path.join(dir, e.name), depth + 1));
  };
  return names.some((name) => {
    try {
      return fs.lstatSync(path.join(worktree, name)).isDirectory() && look(path.join(worktree, name), 1);
    } catch {
      return false;
    }
  });
}

export async function refSha(repoPath, ref, env) {
  const found = await git(repoPath, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], { env });
  return found.ok ? found.out.trim() : null;
}

// Every ref under `prefix` with the commit it points at. A list that cannot be read is empty: nothing is a candidate.
export async function listRefs(repoPath, prefix, env) {
  const found = await git(repoPath, ['for-each-ref', '--format=%(refname)%09%(objectname)', prefix], { env });
  if (!found.ok) return [];
  return found.out.split('\n').filter(Boolean).map((line) => {
    const [ref, sha] = line.split('\t');
    return { name: ref.slice(prefix.length + 1), sha };
  });
}

export const SLOW_MS = 120_000;

const isAncestor = async (repoPath, sha, ref, env) => (await git(repoPath, ['merge-base', '--is-ancestor', sha, ref], { env })).ok;

// The default branch here and on origin, those that exist.
export async function defaultRefs(repoPath, name, env) {
  if (!name) return [];
  const refs = [`refs/heads/${name}`, `refs/remotes/origin/${name}`];
  const found = await Promise.all(refs.map((ref) => refSha(repoPath, ref, env)));
  return refs.filter((_, i) => found[i]);
}

// Whether everything on `sha` is already in the default branch: it is an ancestor, or merging it would change
// nothing (a squash merge). `merge-tree` writes the merged tree's objects, unreachable, and touches no ref.
export async function inDefault(repoPath, sha, defaults, env) {
  for (const ref of defaults) if (await isAncestor(repoPath, sha, ref, env)) return true;
  for (const ref of defaults) {
    const merged = await git(repoPath, ['merge-tree', '--write-tree', '--no-messages', ref, sha], { env });
    const tree = await git(repoPath, ['rev-parse', `${ref}^{tree}`], { env });
    if (merged.ok && tree.ok && merged.out.split('\n')[0].trim() === tree.out.trim()) return true;
  }
  return false;
}

// Whether some remote branch holds `sha`.
export async function onRemote(repoPath, sha, env) {
  const found = await git(repoPath, ['for-each-ref', '--count=1', '--format=%(refname)', `--contains=${sha}`, 'refs/remotes'], { env });
  return found.ok && found.out.trim() !== '';
}

// The pull request, in one of `states`, whose head holds `sha`: nothing was committed after it. A head that is not
// here proves nothing.
export async function pullHolding(repoPath, sha, pulls, states, env) {
  for (const pull of pulls) {
    if (!states.includes(pull.state) || !/^[0-9a-f]{40,64}$/.test(pull.headRefOid ?? '')) continue;
    if (pull.headRefOid === sha) return pull;
    const here = await git(repoPath, ['cat-file', '-e', `${pull.headRefOid}^{commit}`], { env });
    if (here.ok && (await isAncestor(repoPath, sha, pull.headRefOid, env))) return pull;
  }
  return null;
}
