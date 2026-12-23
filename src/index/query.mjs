// Reads for the CLI. They come from the index only and never touch the scanned files. Flightdeck's own roadmaps
// (plans.mjs) come with the ones read from files.
import { droppedOf, listDrops } from './drops.mjs';
import { isWithin } from './paths.mjs';
import { loadPlans } from './plans.mjs';
import { attachResults } from './results.mjs';
import { STATE_ORDER, lastChange, quietOf, roadmapState } from './state.mjs';

export function loadRoadmaps(db, config, { roots = [], now = Date.now() } = {}) {
  const tasks = Map.groupBy(db.prepare('SELECT * FROM tasks ORDER BY roadmap, ord').all(), (t) => t.roadmap);
  const drops = listDrops(db);
  const roadmaps = db
    .prepare('SELECT * FROM roadmaps WHERE duplicate_of IS NULL')
    .all()
    .filter((row) => !roots.length || roots.some((root) => isWithin(root, row.path)))
    .map((row) => {
      // An older parser stored plain strings: their phase is unknown.
      const releases = JSON.parse(row.releases).map((each) => (typeof each === 'string' ? { text: each, phase: null } : each));
      const roadmap = {
        ...row,
        ref: `${row.repo}/${row.slug}`,
        // Dropped by the user: replaced in every way that counts, with the why and when kept for `show`.
        dropped: droppedOf(drops, row.path),
        replaced: row.replaced === 1 || drops.some((drop) => drop.path === row.path),
        questions: JSON.parse(row.questions),
        releases: releases.map((release) => release.text),
        releasePhases: releases.map((release) => release.phase),
        phases: JSON.parse(row.phases),
        tasks: (tasks.get(row.path) ?? []).map((task) => ({
          ...task,
          prs: JSON.parse(task.prs),
          detail: task.detail ? JSON.parse(task.detail) : null,
        })),
      };
      roadmap.updated = lastChange(roadmap);
      return roadmap;
    });
  const plans = loadPlans(db, config, { roots, drops });
  plans.forEach((plan) => (plan.updated = lastChange(plan)));
  return settle(attachResults(db, [...roadmaps, ...plans]), config, now);
}

// Sets each roadmap's state and last change, and puts them in board order. Run again once the collectors have
// added pull requests and sessions, since both depend on them.
export function settle(roadmaps, config, now) {
  for (const roadmap of roadmaps) {
    roadmap.state = roadmapState(roadmap, { now, staleDays: config.staleDays });
    roadmap.updated = lastChange(roadmap);
    roadmap.quiet = roadmap.state === 'stuck' ? quietOf(roadmap, now) : null;
  }
  return roadmaps.sort(
    (a, b) =>
      STATE_ORDER.indexOf(a.state) - STATE_ORDER.indexOf(b.state) || b.updated - a.updated || a.ref.localeCompare(b.ref),
  );
}

export function progress(roadmap) {
  const count = (status) => roadmap.tasks.filter((t) => t.status === status).length;
  // A task of an own roadmap ends in `done`, with or without a pull request, and a dropped one is not work to do.
  return roadmap.own
    ? { total: roadmap.tasks.length - count('dropped'), merged: count('done'), inProgress: count('in progress') }
    : { total: roadmap.tasks.length, merged: count('merged'), inProgress: count('in progress') };
}
