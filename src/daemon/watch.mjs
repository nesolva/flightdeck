// `fs.watch` over the roots and the session files. Other agents' builds churn the roots all day, so an event is
// judged by its path before anything is scheduled.
import fs from 'node:fs';
import path from 'node:path';

// What the index holds, for judging events: its task files and the folders of its roadmaps.
export const indexedFiles = (db) => ({
  files: new Set(db.prepare('SELECT file FROM tasks WHERE file IS NOT NULL').all().map((row) => row.file)),
  dirs: new Set(db.prepare('SELECT dir FROM roadmaps').all().map((row) => row.dir)),
});

// True when a change to `name`, relative to `root`, can change the index: a ROADMAP.md, a task file it holds, or a
// file in the tasks folder of a roadmap it holds.
export function changesIndex(root, name, { excluded, index }) {
  if (!name?.endsWith('.md') || excluded(name.split(path.sep).join('/'))) return false;
  const full = path.join(root, name);
  const folder = path.dirname(full);
  return path.basename(full) === 'ROADMAP.md' || index.files.has(full) ||
    (path.basename(folder) === 'tasks' && index.dirs.has(path.dirname(folder)));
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
