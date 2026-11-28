// The branch and checkout of a folder, from git's files. Cheap enough for a hook: no git process.
import fs from 'node:fs';
import path from 'node:path';

export function gitHead(cwd) {
  const empty = { branch: null, repoRoot: null };
  // A removed worktree sits inside its main checkout's folder: walking up from it would find the wrong checkout.
  if (!cwd || !path.isAbsolute(cwd) || !fs.existsSync(cwd)) return empty;
  for (let dir = cwd; ; dir = path.dirname(dir)) {
    const dotGit = path.join(dir, '.git');
    let stat = null;
    try {
      stat = fs.statSync(dotGit);
    } catch {
      // Not the checkout's root: look one folder up.
    }
    if (stat) {
      try {
        const pointer = stat.isDirectory() ? null : /^gitdir:\s*(.+?)\s*$/m.exec(fs.readFileSync(dotGit, 'utf8'));
        const gitDir = pointer ? path.resolve(dir, pointer[1]) : dotGit;
        const head = /^ref:\s*refs\/heads\/(.+?)\s*$/m.exec(fs.readFileSync(path.join(gitDir, 'HEAD'), 'utf8'));
        return { branch: head?.[1] ?? null, repoRoot: dir };
      } catch {
        return { branch: null, repoRoot: dir };
      }
    }
    if (path.dirname(dir) === dir) return empty;
  }
}
