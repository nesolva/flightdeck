// Finds the roadmap or task an id names, for `show`, `snooze` and `pin`.
import path from 'node:path';
import { readCheckout } from '../index/git.mjs';
import { roadmapLine } from './_format.mjs';
import { capped, truncate } from './_output.mjs';

export function cwdIdentity(cwd) {
  for (let dir = cwd; ; dir = path.dirname(dir)) {
    const checkout = readCheckout(dir);
    if (checkout) return checkout.identity;
    if (path.dirname(dir) === dir) return null;
  }
}

function matchRoadmaps(roadmaps, name, cwd) {
  const full = path.resolve(cwd, name);
  for (const match of [
    (r) => r.ref === name,
    (r) => r.path === full || r.dir === full,
    (r) => r.slug === name,
    (r) => r.repo === name,
  ]) {
    const found = roadmaps.filter(match);
    if (found.length) return found;
  }
  return [];
}

const tasksNamed = (roadmaps, id) =>
  roadmaps.flatMap((roadmap) => roadmap.tasks.filter((t) => t.tid === id).map((task) => ({ roadmap, task })));

// A task id repeats across roadmaps: prefer the repo we are standing in, then roadmaps neither done nor replaced.
function narrow(matches, cwd) {
  if (matches.length < 2) return matches;
  const identity = cwdIdentity(cwd);
  let left = matches;
  for (const keep of [(m) => identity && m.roadmap.identity === identity, (m) => !['done', 'replaced'].includes(m.roadmap.state)]) {
    const kept = left.filter(keep);
    if (kept.length) left = kept;
  }
  return left;
}

export function find(roadmaps, query, cwd) {
  const colon = query.lastIndexOf(':');
  if (colon > 0) {
    return { kind: 'task', matches: tasksNamed(matchRoadmaps(roadmaps, query.slice(0, colon), cwd), query.slice(colon + 1)) };
  }
  const tasks = tasksNamed(roadmaps, query);
  if (tasks.length) return { kind: 'task', matches: narrow(tasks, cwd) };
  return { kind: 'roadmap', matches: matchRoadmaps(roadmaps, query, cwd).map((roadmap) => ({ roadmap })) };
}

export function candidates(ctx, query, { kind, matches }, how) {
  if (ctx.values.json) {
    for (const { roadmap, task } of matches) {
      ctx.json({ type: 'candidate', ref: roadmap.ref, path: roadmap.path, state: roadmap.state, id: task?.tid ?? null,
        title: task?.title ?? roadmap.title, status: task?.status ?? null });
    }
    return;
  }
  const refs = new Set(matches.map((m) => m.roadmap.ref));
  const lines = matches.map(({ roadmap, task }) => {
    if (kind === 'task') return `${roadmap.ref}:${task.tid}  ${task.status}  ${truncate(task.title, 60)}`;
    // Two roadmaps can share a ref (same folder name twice in a repo): then only the path tells them apart.
    return refs.size < matches.length ? `${roadmapLine(roadmap)}  ${roadmap.dir}` : roadmapLine(roadmap);
  });
  const wanted = kind === 'task' ? '<roadmap>:<id>' : '<repo/folder or path>';
  ctx.print(`"${query}" matches ${matches.length}; pick one: fdeck ${how} ${wanted}`);
  capped(lines, { all: ctx.values.all, limit: 9, more: `${ctx.typed} --all` }).forEach(ctx.print);
}
