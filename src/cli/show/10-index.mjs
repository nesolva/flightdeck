// The roadmap's own rows: what ROADMAP.md says.
import { conflictOf } from '../../index/conflict.mjs';
import { openRows } from '../../index/needs-you.mjs';
import { conflictMark, nextLine, nextObject, progressText, roadmapObject } from '../_format.mjs';
import { capped, truncate } from '../_output.mjs';

const taskRow = (task) => ({
  id: task.tid,
  title: task.title,
  status: task.status,
  rawStatus: task.raw_status,
  phase: task.phase,
  repo: task.repo,
  depends: task.depends,
  prs: task.prs,
  note: task.note,
  conflict: conflictOf(task),
});

// What only a roadmap made in Flightdeck knows of its tasks.
const ownRow = (task) => ({
  question: task.question,
  answer: task.answer,
  session: task.claim ? { tool: task.claim.tool, id: task.claim.sessionId } : null,
  startedAt: task.startedAt ? new Date(task.startedAt).toISOString() : null,
  finishedAt: task.finishedAt ? new Date(task.finishedAt).toISOString() : null,
});

const resultLine = (each) => `  ${each.id}  ${each.kind}  ${each.name}${each.versions > 1 ? ` (${each.versions} versions)` : ''}${each.url ? `  ${each.url}` : ''}`;

const statusText = (task, all) => {
  if (task.status !== 'other') return task.status;
  return all ? task.raw_status : truncate(task.raw_status, 20);
};

const shortLine = (task) =>
  `  ${(task.tid ?? '—').padEnd(5)}  ${statusText(task, false)}  ${truncate(task.title, 70)}${conflictMark(conflictOf(task))}`;

// A merged row asks nothing more: id, status and title. Any other says on its one line what holds it and where it is.
function fullLine(task) {
  const more = task.status === 'merged' ? [] : [
    task.depends && `depends ${task.depends}`,
    task.prs.length && `PR ${task.prs.map((pr) => pr.url ?? pr.label).join(' ')}`,
    task.note && `note: ${task.note}`,
  ];
  const parts = [`  ${(task.tid ?? '—').padEnd(5)}  ${statusText(task, true)}  ${task.title}`, ...more.filter(Boolean)];
  return `${parts.join(' · ')}${conflictMark(conflictOf(task))}`;
}

// Rows under their phase, in roadmap order, each phase after its release lines; what has no phase goes first. A phase
// with a release line and no row goes after the ones with rows: the index does not say where it stood.
function byPhase(roadmap) {
  const groups = new Map([[null, { releases: [], rows: [] }]]);
  const group = (phase) => groups.get(phase) ?? groups.set(phase, { releases: [], rows: [] }).get(phase);
  roadmap.tasks.forEach((task) => group(task.phase).rows.push(fullLine(task)));
  roadmap.releases.forEach((text, i) => group(roadmap.releasePhases[i]).releases.push(`  ${text}`));
  return [...groups].flatMap(([phase, { releases, rows }]) => [...(phase === null ? [] : [phase]), ...releases, ...rows]);
}

// The short list: open rows first, so none is left out while a closed one is in. Returns the rows it shows too.
function openFirst(roadmap, more) {
  const open = new Set(openRows(roadmap));
  const tasks = [...open, ...roadmap.tasks.filter((task) => !open.has(task))];
  const lines = capped(tasks.map(shortLine), { more });
  const cut = lines.length < tasks.length;
  const shown = cut ? tasks.slice(0, lines.length - 1) : tasks;
  const hiddenOpen = open.size - shown.filter((task) => open.has(task)).length;
  if (hiddenOpen) lines[lines.length - 1] = `… ${tasks.length - shown.length} more, ${hiddenOpen} of them open: ${more}`;
  return { lines, shown };
}

export default {
  task({ roadmap, task, all }) {
    const text = (value, max) => (all ? value : truncate(value, max));
    const where = [task.repo && `repo ${task.repo}`, task.depends && `depends ${task.depends}`, task.phase];
    const lines = [
      `${task.tid ?? '(no id)'}  ${task.title}`,
      `${task.raw_status || task.status} · ${roadmap.ref}${conflictMark(conflictOf(task))}`,
      where.filter(Boolean).join(' · '),
      task.prs.length ? `PR ${task.prs.map((pr) => pr.url ?? pr.label).join(' ')}` : '',
      task.note ? `note: ${text(task.note, 160)}` : '',
      task.question ? `${task.status === 'blocked' ? 'blocked' : 'asked'}: ${text(task.question, 300)}` : '',
      task.answer ? `the user answered: ${text(task.answer, 300)}` : '',
    ].filter(Boolean);
    const results = (roadmap.results ?? []).filter((each) => each.tid === task.tid);
    if (results.length) lines.push('results:', ...capped(results.map(resultLine), { all, more: `fdeck result list ${roadmap.ref}:${task.tid} --all`, limit: 4 }));
    return { lines, data: { type: 'task', ref: roadmap.ref, state: roadmap.state, ...taskRow(task), ...(roadmap.own ? ownRow(task) : {}), results } };
  },

  roadmap({ roadmap, sessions = [], all, more }) {
    const lines = [`${roadmap.ref}  ${roadmap.state}  ${roadmap.title ?? ''}`];
    // Dropped with `fdeck drop`: the why and when, since the roadmap's own files say nothing of it.
    if (roadmap.dropped) lines.push(`dropped ${roadmap.dropped.at.slice(0, 10)}${roadmap.dropped.reason ? `: ${roadmap.dropped.reason}` : ''}`);
    if (roadmap.error) lines.push(`unparsed: ${roadmap.error}`, roadmap.path);
    else lines.push(`${progressText(roadmap, true)} · project ${roadmap.project}`);
    if (roadmap.goal) lines.push(`goal: ${all ? roadmap.goal : truncate(roadmap.goal, 160)}`);
    const next = nextObject(roadmap, sessions);
    // Outside the ten lines of the rows.
    if (next) lines.push(nextLine(next));
    const list = all ? { lines: byPhase(roadmap), shown: roadmap.tasks } : openFirst(roadmap, more);
    lines.push(...list.lines);
    if (roadmap.questions.length) {
      lines.push(`open questions: ${roadmap.questions.length}`);
      const questions = roadmap.questions.map((q) => `  - ${all ? q : truncate(q, 100)}`);
      lines.push(...capped(questions, { all, more, limit: 4 }));
    }
    const results = roadmap.results ?? [];
    if (results.length) lines.push(`results: ${results.length} · fdeck result list ${roadmap.ref}`);
    const { questions, ...summary } = roadmapObject(roadmap);
    return {
      lines,
      // The rows the text lists, for the old-index warning.
      shown: list.shown,
      data: { ...summary, dropped: roadmap.dropped, next, goal: roadmap.goal, plan: roadmap.plan, releases: roadmap.releases, questions: roadmap.questions, results, ...(roadmap.own ? { autopilot: roadmap.autopilot, branch: roadmap.branch, worktree: roadmap.worktree } : {}) },
      rows: roadmap.tasks.map((task) => ({ type: 'task-row', ref: roadmap.ref, ...taskRow(task), ...(roadmap.own ? ownRow(task) : {}) })),
    };
  },
};
