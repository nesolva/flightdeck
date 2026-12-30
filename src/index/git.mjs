// Reads what the index needs from a checkout's git files, without spawning git.
import fs from 'node:fs';
import path from 'node:path';

const read = (file) => {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
};

const real = (file) => {
  try {
    return fs.realpathSync(file);
  } catch {
    return path.resolve(file);
  }
};

// `host/path` in lower case, so ssh and https remotes of one repo match. Credentials never survive.
export function normalizeOrigin(url) {
  let value = url.trim();
  const scp = /^(?:[^@/]+@)?([^/:]{2,}):(?!\/\/)(.*)$/.exec(value);
  if (!value.includes('://') && scp) {
    value = `${scp[1]}/${scp[2]}`;
  } else {
    try {
      const parsed = new URL(value);
      value = `${parsed.host}${parsed.pathname}`;
    } catch {
      // A local path, or a URL too odd to parse: keep it, minus any credentials.
      value = value.replace(/\/\/[^/]*@/, '//');
    }
  }
  return value.replace(/\/+$/, '').replace(/\.git$/, '').toLowerCase();
}

function originUrl(config) {
  let inOrigin = false;
  for (const line of (config ?? '').split(/\r?\n/)) {
    const section = /^\s*\[(.*)\]/.exec(line);
    if (section) inOrigin = /^remote\s+"origin"$/.test(section[1].trim());
    else if (inOrigin) {
      const url = /^\s*url\s*=\s*(.+?)\s*$/.exec(line);
      if (url) return url[1];
    }
  }
  return null;
}

// The git folders of the checkout rooted at `dir`, or null when `dir` is not one. `linked`: a linked worktree, which
// has a `commondir` pointer.
function gitDirs(dir) {
  const dotGit = path.join(dir, '.git');
  let stat;
  try {
    stat = fs.statSync(dotGit);
  } catch {
    return null;
  }
  let gitDir = dotGit;
  if (!stat.isDirectory()) {
    const pointer = /^gitdir:\s*(.+?)\s*$/m.exec(read(dotGit) ?? '');
    if (!pointer) return null;
    gitDir = path.resolve(dir, pointer[1]);
  }
  const commonPointer = read(path.join(gitDir, 'commondir'));
  return { commonDir: real(commonPointer ? path.resolve(gitDir, commonPointer.trim()) : gitDir), linked: Boolean(commonPointer) };
}

// The branch origin/HEAD points at, or null when the checkout does not record it: unknown, never a guess.
export function defaultBranchOf(dir) {
  const dirs = gitDirs(dir);
  const pointed = dirs && /^ref:\s*refs\/remotes\/origin\/(\S+)\s*$/.exec(read(path.join(dirs.commonDir, 'refs', 'remotes', 'origin', 'HEAD')) ?? '');
  return pointed ? pointed[1] : null;
}

// The commits a branch is at in this checkout, here and as last fetched from origin. Empty when it is in neither.
export function branchTips(dir, branch) {
  const dirs = gitDirs(dir);
  if (!dirs) return [];
  const packed = (read(path.join(dirs.commonDir, 'packed-refs')) ?? '').split('\n').map((line) => line.trim().split(' '));
  return [`refs/heads/${branch}`, `refs/remotes/origin/${branch}`]
    .map((ref) => read(path.join(dirs.commonDir, ref))?.trim() || packed.find(([, name]) => name === ref)?.[0])
    .filter(Boolean);
}

// Describes the checkout rooted at `dir`, or returns null when `dir` is not one.
export function readCheckout(dir) {
  const dirs = gitDirs(dir);
  if (!dirs) return null;
  const { commonDir } = dirs;
  const url = originUrl(read(path.join(commonDir, 'config')));
  const origin = url ? normalizeOrigin(url) : null;
  // A linked worktree goes by its main checkout's folder name.
  const main = !dirs.linked;
  const named = !main && path.basename(commonDir) === '.git' ? path.dirname(commonDir) : dir;
  return { path: dir, name: path.basename(named), identity: origin ?? commonDir, origin, main };
}
