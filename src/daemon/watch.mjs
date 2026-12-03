// `fs.watch` over the roots and the session files. Other agents' builds churn the roots all day, so an event is
// judged by its path before anything is scheduled.
import fs from 'node:fs';
import path from 'node:path';
import { MAX_BYTES, parseRoadmap } from '../index/parse.mjs';

// What the index holds, for judging events: its roadmaps, their folders and their task files.
export const indexedFiles = (db) => ({
  roadmaps: new Set(db.prepare('SELECT path FROM roadmaps').all().map((row) => row.path)),
  files: new Set(db.prepare('SELECT file FROM tasks WHERE file IS NOT NULL').all().map((row) => row.file)),
  dirs: new Set(db.prepare('SELECT dir FROM roadmaps').all().map((row) => row.dir)),
});

// A Markdown file the index does not know yet, which the next scan would take as a roadmap.
function isNewRoadmap(file) {
  try {
    // As in the scan, a symlink is not a file.
    const stat = fs.lstatSync(file);
    return stat.isFile() && stat.size <= MAX_BYTES && parseRoadmap(fs.readFileSync(file, 'utf8')) !== null;
  } catch {
    // Gone or unreadable: the periodic scan still looks.
    return false;
  }
}

// True when a change to `name`, relative to `root`, can change the index: a ROADMAP.md, a roadmap or task file it
// holds, a file in the tasks folder of a roadmap it holds, or a new roadmap under another name.
export function changesIndex(root, name, { excluded, index }) {
  if (!name?.endsWith('.md') || excluded(name.split(path.sep).join('/'))) return false;
  const full = path.join(root, name);
  const folder = path.dirname(full);
  return path.basename(full) === 'ROADMAP.md' || index.roadmaps?.has(full) || index.files.has(full) ||
    (path.basename(folder) === 'tasks' && index.dirs.has(path.dirname(folder))) || isNewRoadmap(full);
}

// Collects items and hands them over together: `delayMs` after the first one, and no sooner than `gapMs` after the
// last run. The timer is not pushed back, so a steady stream of changes still gets through.
export function batcher(work, { delayMs, gapMs = 0 }) {
  const pending = new Set();
  let timer = null;
  let last = -Infinity;
  return {
    add(item) {
      pending.add(item);
      timer ??= setTimeout(() => {
        timer = null;
        last = performance.now();
        const items = [...pending];
        pending.clear();
        work(items);
      }, Math.max(delayMs, last + gapMs - performance.now()));
    },
    stop() {
      clearTimeout(timer);
      timer = null;
    },
  };
}

// Returns a function that closes the watcher. A folder that cannot be watched is reported, not fatal: the periodic
// scan still finds its changes.
export function watch(dir, options, onName, onError) {
  try {
    const watcher = fs.watch(dir, options, (event, name) => onName(name));
    watcher.on('error', onError);
    return () => watcher.close();
  } catch (error) {
    onError(error);
    return () => {};
  }
}
