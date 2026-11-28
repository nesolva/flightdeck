import fs from 'node:fs';
import path from 'node:path';
import { readCheckout } from '../index/git.mjs';
import { roadmapLine } from './_format.mjs';
import { readIndex } from './_index.mjs';
import { CliError, capped, truncate } from './_output.mjs';

const SECTIONS = new URL('./show/', import.meta.url);

// One file per source in `show/`, run in file-name order. Each may export `roadmap(ctx)` and `task(ctx)`,
// returning `{ lines, data, rows }`: `data` joins the first JSON object, `rows` are further objects.
async function loadSections() {
  const names = fs.readdirSync(SECTIONS).filter((name) => name.endsWith('.mjs')).sort();
  return Promise.all(names.map(async (name) => (await import(new URL(name, SECTIONS))).default));
}

function cwdIdentity(cwd) {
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

// A task id repeats across roadmaps: prefer the repo we are standing in, then roadmaps that are not done.
function narrow(matches, cwd) {
  if (matches.length < 2) return matches;
  const identity = cwdIdentity(cwd);
  let left = matches;
  for (const keep of [(m) => identity && m.roadmap.identity === identity, (m) => m.roadmap.state !== 'done']) {
    const kept = left.filter(keep);
    if (kept.length) left = kept;
  }
  return left;
}

function find(roadmaps, query, cwd) {
  const colon = query.lastIndexOf(':');
  if (colon > 0) {
    return { kind: 'task', matches: tasksNamed(matchRoadmaps(roadmaps, query.slice(0, colon), cwd), query.slice(colon + 1)) };
  }
  const tasks = tasksNamed(roadmaps, query);
  if (tasks.length) return { kind: 'task', matches: narrow(tasks, cwd) };
  return { kind: 'roadmap', matches: matchRoadmaps(roadmaps, query, cwd).map((roadmap) => ({ roadmap })) };
}

function candidates(ctx, query, { kind, matches }) {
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
  const how = kind === 'task' ? `fdeck show <roadmap>:<id>` : 'fdeck show <repo/folder or path>';
  ctx.print(`"${query}" matches ${matches.length}; pick one: ${how}`);
  capped(lines, { all: ctx.values.all, limit: 9, more: `${ctx.typed} --all` }).forEach(ctx.print);
}

export default {
  summary: 'one roadmap or one task in full',
  usage: 'fdeck show <roadmap|task-id|roadmap:task-id> [--all] [--json] [--root <dir>]',
  details: [
    '<roadmap> is its repo/folder ref, its folder name, its repo, or a path.',
    'A task id found in several roadmaps narrows to the current repo, then to unfinished roadmaps.',
    '--all  nothing shortened',
    '--json never shortened. A task is one object: type, ref, state, id, title, status, rawStatus, phase, repo,',
    '       depends, prs, note, file, branch, baseBranch, gate, reviewTier, goal, criteria, result, sessions (the',
    '       objects of `fdeck sessions --json`), pulls (number, state, checks { passed, pending, failing }, ...),',
    '       localci (id, suite, kind, state, scope, seconds, tests, passed, failed, reason, failure; "unknown" without',
    '       localci).',
    '       A roadmap is one object (type, ref, state, repo, project, title, goal, plan, path, error, total, merged,',
    '       inProgress, releases, questions, updatedAt) followed by one object of type "task-row" per task.',
    '       Several matches are objects of type "candidate": ref, path, state, id, title, status.',
    'Exit 1 when nothing matches, 2 when several do.',
  ],
  positionals: 1,
  async run(ctx) {
    const [query] = ctx.positionals;
    if (!query) throw new CliError('show needs a roadmap or a task id: see fdeck help show', 2);
    const index = await readIndex(ctx);
    const found = find(index.roadmaps, query, ctx.cwd);
    if (!found.matches.length) throw new CliError(`no roadmap or task "${query}" in the index`);
    if (found.matches.length > 1) {
      candidates(ctx, query, found);
      return 2;
    }
    const context = { ...index, ...found.matches[0], env: ctx.env, all: Boolean(ctx.values.all), more: `${ctx.typed} --all` };
    const parts = [];
    for (const section of await loadSections()) {
      if (section[found.kind]) parts.push(await section[found.kind](context));
    }
    if (ctx.values.json) {
      ctx.json(Object.assign({}, ...parts.map((part) => part.data)));
      parts.flatMap((part) => part.rows ?? []).forEach((row) => ctx.json(row));
    } else {
      parts.flatMap((part) => part.lines).forEach(ctx.print);
    }
    return 0;
  },
};
