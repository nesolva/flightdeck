// Claude projects with several repos: the extra directories a repo's own Claude Code settings add. The user-level
// list is never read (every session gets it), and nothing but these paths is kept from the files.
import fs from 'node:fs';
import path from 'node:path';
import { expandHome } from './config.mjs';
import { isWithin } from './paths.mjs';

const SETTINGS = ['.claude/settings.json', '.claude/settings.local.json'];

function addedDirectories(repoPath) {
  return SETTINGS.flatMap((name) => {
    try {
      const list = JSON.parse(fs.readFileSync(path.join(repoPath, name), 'utf8'))?.permissions?.additionalDirectories;
      return Array.isArray(list) ? list.filter((dir) => typeof dir === 'string') : [];
    } catch {
      return [];
    }
  });
}

const real = (dir) => {
  try {
    return fs.realpathSync(dir);
  } catch {
    return null;
  }
};

// A directory counts for the innermost indexed checkout that holds it. An added one only counts when that is
// another repo, and `.claude` folders are tool data, not projects.
export function repoResolver(repos) {
  const innermost = [...repos].sort((a, b) => b.path.length - a.path.length);
  const holding = (dir) => innermost.find((candidate) => isWithin(candidate.path, dir)) ?? null;
  return {
    holding,
    added(from, directory) {
      const dir = real(directory);
      const other = dir && holding(dir);
      if (!other || other.identity === from.identity) return null;
      return path.relative(other.path, dir).split(path.sep).includes('.claude') ? null : other;
    },
  };
}

// Pairs of [declaring repo, added repo].
export function claudeLinks(repos) {
  const resolve = repoResolver(repos);
  const links = [];
  for (const repo of [...repos].sort((a, b) => a.path.localeCompare(b.path))) {
    for (const added of addedDirectories(repo.path)) {
      const other = resolve.added(repo, path.resolve(repo.path, expandHome(added)));
      if (other) links.push([repo, other]);
    }
  }
  return links;
}
