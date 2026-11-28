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

// Describes the checkout rooted at `dir`, or returns null when `dir` is not one.
export function readCheckout(dir) {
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
  const commonDir = real(commonPointer ? path.resolve(gitDir, commonPointer.trim()) : gitDir);
  const url = originUrl(read(path.join(commonDir, 'config')));
  const origin = url ? normalizeOrigin(url) : null;
  // A linked worktree has a `commondir` pointer. It goes by its main checkout's folder name.
  const main = !commonPointer;
  const named = !main && path.basename(commonDir) === '.git' ? path.dirname(commonDir) : dir;
  return { path: dir, name: path.basename(named), identity: origin ?? commonDir, origin, main };
}
