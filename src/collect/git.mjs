// Branches and worktrees, read live with `git` (about a tenth of a second for fifty repos), so nothing is cached.
// Only porcelain and `--format` output is parsed.
import fs from 'node:fs';
import path from 'node:path';
import { isWithin } from '../index/paths.mjs';
import { pool, run } from './run.mjs';

const PARALLEL = 8;
const DAY = 24 * 60 * 60 * 1000;
const NEVER_FORGOTTEN = new Set(['main', 'master']);

export async function git(cwd, args, { env = process.env, input, timeout } = {}) {
  const result = await run('git', args, { cwd, input, timeout, env: { ...env, LC_ALL: 'C', GIT_OPTIONAL_LOCKS: '0' } });
  return { ok: result.code === 0, out: result.stdout };
}

const lines = (text) => text.split('\n').filter(Boolean);

export function parseWorktrees(text) {
  return text.split('\n\n').flatMap((block) => {
    const fields = new Map(lines(block).map((line) => [line.split(' ', 1)[0], line.slice(line.indexOf(' ') + 1)]));
    if (!fields.has('worktree') || fields.has('bare')) return [];
    return [{
      // Git writes forward slashes on Windows; every other path here has the system's.
      path: process.platform === 'win32' ? path.resolve(fields.get('worktree')) : fields.get('worktree'),
      head: fields.get('HEAD') ?? null,
      branch: fields.get('branch')?.replace(/^refs\/heads\//, '') ?? null,
      prunable: fields.has('prunable'),
      locked: fields.has('locked'),
    }];
  });
}

async function refs(cwd, patterns, options) {
  const format = '--format=%(refname)%00%(objectname)%00%(committerdate:unix)%00%(symref)';
  const { out } = await git(cwd, ['for-each-ref', format, ...patterns], options);
  return lines(out).map((line) => {
    const [name, sha, date, symref] = line.split('\0');
    return { name, sha, date: Number(date) * 1000, symref };
  });
}

// The default branch is what origin/HEAD points at, else main, else master. `refs` holds its local and origin
// copies: the local one is often behind.
function defaultOf(list) {
  const has = (name) => list.some((ref) => ref.name === name);
  const pointed = list.find((ref) => ref.name === 'refs/remotes/origin/HEAD')?.symref.replace('refs/remotes/origin/', '');
  const name = pointed || ['main', 'master'].find((n) => has(`refs/heads/${n}`) || has(`refs/remotes/origin/${n}`)) || null;
  return { name, refs: name ? [`refs/heads/${name}`, `refs/remotes/origin/${name}`].filter(has) : [] };
}

// The refs that hold a repo's default branch: none when it has no commit yet, or git cannot say.
export const defaultRefs = async (cwd, options) => defaultOf(await refs(cwd, ['refs/heads', 'refs/remotes/origin'], options)).refs;

// When a branch was created, and whether it ever got a commit of its own, from its reflog.
function readReflog(commonDir, branch) {
  let text = '';
  try {
    text = fs.readFileSync(path.join(commonDir, 'logs', 'refs', 'heads', branch), 'utf8');
  } catch {
    return { created: null, ownWork: false };
  }
  const entries = lines(text);
  const first = /^\S+ \S+ .*> (\d+) [+-]\d{4}\t(.*)$/.exec(entries[0] ?? '');
  return {
    created: first?.[2].startsWith('branch: Created') ? Number(first[1]) * 1000 : null,
    ownWork: entries.some((entry) => /\t(commit|cherry-pick)\b/.test(entry)),
  };
}

async function readBranches(repoPath, options) {
  const list = await refs(repoPath, ['refs/heads', 'refs/remotes/origin'], options);
  const fallback = defaultOf(list);
  const heads = list.filter((ref) => ref.name.startsWith('refs/heads/'));
  const others = heads.filter((ref) => ref.name !== `refs/heads/${fallback.name}`);
  if (!others.length) return { defaultBranch: fallback.name, branches: [] };

  const common = await git(repoPath, ['rev-parse', '--path-format=absolute', '--git-common-dir'], options);
  const commonDir = common.out.trim();
  let merged = new Set();
  let firstParent = new Set();
  if (fallback.refs.length) {
    const args = ['for-each-ref', '--format=%(refname)', ...fallback.refs.map((ref) => `--merged=${ref}`), 'refs/heads'];
    merged = new Set(lines((await git(repoPath, args, options)).out));
    if (others.some((ref) => merged.has(ref.name))) {
      firstParent = new Set(lines((await git(repoPath, ['rev-list', '--first-parent', ...fallback.refs], options)).out));
    }
  }
  return {
    defaultBranch: fallback.name,
    branches: others.map((ref) => {
      const name = ref.name.slice('refs/heads/'.length);
      const { created, ownWork } = readReflog(commonDir, name);
      // Being inside the default branch is not enough: so is a branch that never had a commit. It counts as merged
      // when its tip came in through a merge commit, or it had work of its own.
      const mergedIn = merged.has(ref.name) && (ownWork || !firstParent.has(ref.sha));
      return { name, sha: ref.sha, committed: ref.date, created, mergedIn };
    }),
  };
}

// One entry per repository (not per checkout) among the indexed ones: `git worktree list` names its main worktree
// first, whichever checkout it is asked from.
export async function readRepos(rows, { env = process.env, roots = [], branches = true } = {}) {
  const found = new Map();
  const covered = new Set();
  const inRoots = (dir) => !roots.length || roots.some((root) => isWithin(root, dir));
  // Main checkouts first, so a linked one is only asked about when its main checkout is not indexed.
  for (const main of [1, 0]) {
    const wanted = rows.filter((row) => row.main === main && !covered.has(row.path) && inRoots(row.path));
    await pool(wanted, PARALLEL, async (row) => {
      const listed = await git(row.path, ['worktree', 'list', '--porcelain'], { env });
      if (!listed.ok) return;
      const worktrees = parseWorktrees(listed.out);
      const key = worktrees[0]?.path ?? row.path;
      worktrees.forEach((worktree) => covered.add(worktree.path));
      if (!found.has(key)) found.set(key, { row, path: key, worktrees });
    });
  }
  return pool([...found.values()], PARALLEL, async ({ row, path: mainPath, worktrees }) => ({
    name: row.name,
    project: row.project,
    identity: row.identity,
    path: row.path,
    worktrees: worktrees.map((worktree) => ({ ...worktree, main: worktree.path === mainPath })),
    ...(branches ? await readBranches(row.path, { env }) : { defaultBranch: null, branches: [] }),
  }));
}

const isLiveOn = (session, repo, branch, worktree, now, staleDays) =>
  session.state !== 'ended' &&
  // A session that never said goodbye must not keep a branch alive forever.
  !(now - Date.parse(session.lastEvent) >= staleDays * DAY) &&
  ((session.repo === repo.name && session.branch === branch) ||
    Boolean(worktree && !worktree.main && session.cwd && isWithin(worktree.path, session.cwd)));

// Whether a merged pull request took this branch with it: its tip is the pull request's head, or came before it. A
// head that is not here (a fork's branch of the same name) or not recorded (cached before it was asked for) proves
// nothing. A commit made after the merge is new work.
async function mergedByPull(repo, branch, pulls) {
  for (const pull of pulls) {
    if (pull.state !== 'MERGED' || !/^[0-9a-f]{40,64}$/.test(pull.headRefOid ?? '')) continue;
    if (pull.headRefOid === branch.sha) return pull;
    const here = await git(repo.path, ['cat-file', '-e', `${pull.headRefOid}^{commit}`]);
    if (here.ok && (await git(repo.path, ['merge-base', '--is-ancestor', branch.sha, pull.headRefOid])).ok) return pull;
  }
  return undefined;
}

// A branch is forgotten when it is merged and still here, or when it has no open pull request, no commit for
// `staleDays` and no live session. `data` is what `fetchPulls` has for this repo, if anything.
export async function forgottenBranches(repo, { data, sessions = [], now, staleDays }) {
  const found = [];
  for (const branch of repo.branches) {
    // Whatever the default branch is guessed to be, the main checkout's branch is in use, and its folder is not a
    // worktree to clean.
    if (NEVER_FORGOTTEN.has(branch.name) || repo.worktrees.some((each) => each.main && each.branch === branch.name)) continue;
    const pulls = (data?.pulls ?? []).filter((pull) => pull.headRefName === branch.name);
    if (pulls.some((pull) => pull.state === 'OPEN')) continue;
    const mergedPull = await mergedByPull(repo, branch, pulls);
    const worktree = repo.worktrees.find((each) => each.branch === branch.name && !each.main) ?? null;
    // A branch just made from an old commit is not forgotten yet, so its creation counts as activity too.
    const idle = now - Math.max(branch.committed, branch.created ?? 0);
    let why = null;
    if (mergedPull || branch.mergedIn) why = 'merged';
    else if (idle >= staleDays * DAY && !sessions.some((s) => isLiveOn(s, repo, branch.name, worktree, now, staleDays))) why = 'stale';
    if (!why) continue;
    const listed = pulls.length > 0 || Boolean(data?.pulls && !data.truncated);
    found.push({
      repo: repo.name,
      project: repo.project,
      branch: branch.name,
      why,
      pr: mergedPull?.number ?? null,
      prUnknown: why === 'stale' && !listed,
      lastCommit: branch.committed,
      idleDays: Math.floor(idle / DAY),
      worktree: worktree?.path ?? null,
    });
  }
  return found;
}

// The commits that are on `branch` and not on the default one, and the branch's tips, here and on origin.
export async function branchCommits(repoPath, branch, { env = process.env } = {}) {
  const list = await refs(repoPath, [`refs/heads/${branch}`, `refs/remotes/origin/${branch}`, 'refs/heads/main',
    'refs/heads/master', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main', 'refs/remotes/origin/master'], { env });
  const own = list.filter((ref) => ref.name === `refs/heads/${branch}` || ref.name === `refs/remotes/origin/${branch}`);
  const fallback = defaultOf(list);
  if (!own.length || fallback.name === branch) return { tips: own.map((ref) => ref.sha), shas: [] };
  // The default branch can have a name that was not asked for above (origin/HEAD says which).
  const base = fallback.refs.length ? fallback.refs : fallback.name ? [`refs/remotes/origin/${fallback.name}`] : [];
  if (!base.length) return { tips: own.map((ref) => ref.sha), shas: [] };
  const args = ['rev-list', '--max-count=200', ...own.map((ref) => ref.name), '--not', ...base, '--'];
  return { tips: own.map((ref) => ref.sha), shas: lines((await git(repoPath, args, { env })).out) };
}

// Folders under a worktree whose name is in `buildDirs`, without going into them or into other worktrees.
function namedFolders(worktree, buildDirs, others) {
  const found = [];
  const walk = (dir) => {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name === '.git') continue;
      const full = path.join(dir, entry.name);
      if (others.has(full)) continue;
      if (buildDirs.has(entry.name)) found.push(full);
      // A nested repo's folders are not this worktree's to judge.
      else if (!fs.existsSync(path.join(full, '.git'))) walk(full);
    }
  };
  walk(worktree);
  return found;
}

// What `du` does, for Windows: the size of the files under `dir`, without following links.
async function sizeOf(dir) {
  let total = 0;
  const waiting = [dir];
  while (waiting.length) {
    const folder = waiting.pop();
    const entries = await fs.promises.readdir(folder, { withFileTypes: true }).catch(() => []);
    const sizes = await pool(entries, 32, async (entry) => {
      const full = path.join(folder, entry.name);
      if (entry.isDirectory()) waiting.push(full);
      else if (entry.isFile()) return (await fs.promises.lstat(full).catch(() => null))?.size ?? 0;
      return 0;
    });
    total += sizes.reduce((a, b) => a + b, 0);
  }
  return total;
}

// Bytes on disk of each folder. `du` prints what it can even when some file cannot be read.
export async function folderSizes(folders, env, { platform = process.platform } = {}) {
  if (!folders.length) return new Map();
  if (platform === 'win32') return new Map(await Promise.all(folders.map(async (dir) => [dir, await sizeOf(dir)])));
  const { stdout } = await run('du', ['-sk', ...folders], { env, timeout: 600_000 });
  return new Map(
    lines(stdout).map((line) => {
      const tab = line.indexOf('\t');
      return [line.slice(tab + 1), Number(line.slice(0, tab)) * 1024];
    }),
  );
}

// The folders a relative path is inside of, outermost first, without the worktree itself.
const foldersAbove = (dir) => dir.split('/').slice(0, -1).map((_, i, parts) => parts.slice(0, i + 1).join('/'));
// A name no repo uses: git ignores it in a folder only when it ignores whatever is put there.
const ANYTHING = 'fdeck-any-folder';

// The folders named in `buildDirs` under a worktree, by what git says of them: `ignored` is build output; `tracked`
// holds committed files, so it is source with a build-like name; `unignored` is neither; `holding` is ignored but has
// another worktree inside, so it stays. Paths are absolute.
// Inside a folder whose whole content git ignores, a build-like name says nothing (a Python environment holds pip's
// own `build` module), so nothing there is build output. Asking for the content and not for the folder also finds the
// environments that git ignores through a `*` .gitignore of their own.
export async function buildFolders(worktree, { buildDirs, worktrees, env = process.env }) {
  const nested = new Set(worktrees.filter((other) => other !== worktree && isWithin(worktree, other)));
  const named = namedFolders(worktree, new Set(buildDirs), nested).map((dir) => path.relative(worktree, dir).split(path.sep).join('/'));
  if (!named.length) return { ignored: [], tracked: [], unignored: [], holding: [] };
  const asked = [...named, ...new Set(named.flatMap(foldersAbove).map((dir) => `${dir}/${ANYTHING}`))];
  const result = await git(worktree, ['check-ignore', '-z', '--stdin'], { env, input: asked.map((n) => `${n}/\0`).join('') });
  const hit = new Set(result.out.split('\0').filter(Boolean).map((dir) => dir.replace(/\/$/, '')));
  const ignoredAll = named.filter((dir) => hit.has(dir) && !foldersAbove(dir).some((above) => hit.has(`${above}/${ANYTHING}`)));
  // A worktree registered inside it (`git worktree add dist/wt`) is not build output: removing the folder would take it.
  const holds = (dir) => [...nested].some((other) => isWithin(path.join(worktree, dir), other));
  const ignored = ignoredAll.filter((dir) => !holds(dir));
  const holding = ignoredAll.filter(holds);
  const rest = named.filter((dir) => !hit.has(dir));
  const tracked = [];
  for (const dir of rest) {
    if ((await git(worktree, ['ls-files', '-z', '--', `${dir}/`], { env })).out) tracked.push(dir);
  }
  const abs = (list) => list.map((dir) => path.join(worktree, dir));
  return { ignored: abs(ignored), tracked: abs(tracked), unignored: abs(rest.filter((dir) => !tracked.includes(dir))), holding: abs(holding) };
}

// The size of one worktree, without the worktrees nested in it, and of its build output: folders named in
// `buildDirs` that git ignores. `build` has each folder's size.
export async function measureWorktree(worktree, { buildDirs, worktrees, env = process.env }) {
  const nested = worktrees.filter((other) => other !== worktree && isWithin(worktree, other));
  // Only the outermost: its size already holds the ones nested further down.
  const direct = nested.filter((one) => !nested.some((other) => other !== one && isWithin(other, one)));
  const { ignored } = await buildFolders(worktree, { buildDirs, worktrees, env });
  const whole = (await folderSizes([worktree], env)).get(worktree) ?? 0;
  const inner = [...(await folderSizes(direct, env)).values()].reduce((a, b) => a + b, 0);
  const output = await folderSizes(ignored, env);
  const build = ignored.map((dir) => ({ path: dir, bytes: output.get(dir) ?? 0 }));
  return {
    bytes: Math.max(0, whole - inner),
    buildBytes: build.reduce((a, b) => a + b.bytes, 0),
    buildDirs: ignored.map((dir) => path.relative(worktree, dir)),
    build,
  };
}

// The state of one checkout, from one `git status`: its head, whether it has changes (tracked or untracked), and how
// far it is ahead of or behind the upstream as last fetched (Flightdeck never fetches). null is unknown: git failing,
// and no upstream for ahead and behind.
export async function repoState(repoPath, { env = process.env } = {}) {
  const { ok, out } = await git(repoPath, ['status', '--porcelain=v2', '--branch', '--untracked-files=normal'], { env });
  if (!ok) return { head: null, dirty: null, ahead: null, behind: null };
  const rows = lines(out);
  const header = (name) => rows.find((row) => row.startsWith(`# ${name} `))?.slice(name.length + 3) ?? null;
  const branch = header('branch.head');
  const oid = header('branch.oid');
  const counts = /^\+(\d+) -(\d+)$/.exec(header('branch.ab') ?? '');
  return {
    head: { branch: branch === null || branch === '(detached)' ? null : branch, sha: !oid || oid === '(initial)' ? null : oid.slice(0, 7) },
    dirty: rows.some((row) => !row.startsWith('#')),
    ahead: counts ? Number(counts[1]) : null,
    behind: counts ? Number(counts[2]) : null,
  };
}
