import fs from 'node:fs';
import path from 'node:path';
import { readCheckout } from './git.mjs';
import { globMatcher } from './glob.mjs';

// Walks one root. Excludes match paths relative to it, so a root may itself live under an excluded folder name.
export function scanRoot(root, exclude) {
  const excluded = globMatcher(exclude);
  const repos = [];
  // Every Markdown file: which of them are roadmaps is told by their text.
  const candidates = [];
  const unreadableDirs = [];
  const walk = (dir, repo) => {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      unreadableDirs.push(dir);
      return;
    }
    if (entries.some((entry) => entry.name === '.git')) {
      const checkout = readCheckout(dir);
      if (checkout) {
        repo = { ...checkout, root };
        repos.push(repo);
      }
    }
    for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      // Symlinks are neither files nor directories here, so a link cycle cannot trap the walk.
      if (entry.name === '.git') continue;
      const full = path.join(dir, entry.name);
      const rel = path.relative(root, full).split(path.sep).join('/');
      if (excluded(rel)) continue;
      if (entry.isDirectory()) walk(full, repo);
      else if (entry.isFile() && entry.name.endsWith('.md')) candidates.push({ path: full, root, repo });
    }
  };
  walk(root, null);
  return { repos, candidates, unreadable: unreadableDirs.length, unreadableDirs };
}
