// The roadmap's own rows: what ROADMAP.md says.
import { conflictOf } from '../../index/conflict.mjs';
import { progress } from '../../index/query.mjs';
import { conflictMark, roadmapObject } from '../_format.mjs';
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
    ].filter(Boolean);
    return { lines, data: { type: 'task', ref: roadmap.ref, state: roadmap.state, ...taskRow(task) } };
  },

  roadmap({ roadmap, all, more }) {
    const { total, merged, inProgress } = progress(roadmap);
    const lines = [`${roadmap.ref}  ${roadmap.state}  ${roadmap.title ?? ''}`];
    if (roadmap.error) lines.push(`unparsed: ${roadmap.error}`, roadmap.path);
    else lines.push(`${merged}/${total} merged, ${inProgress} in progress · project ${roadmap.project}`);
    if (roadmap.goal) lines.push(`goal: ${all ? roadmap.goal : truncate(roadmap.goal, 160)}`);
    const tasks = roadmap.tasks.map(
      (t) => `  ${(t.tid ?? '—').padEnd(5)}  ${t.status === 'other' ? truncate(t.raw_status, 20) : t.status}  ${truncate(t.title, 70)}${conflictMark(conflictOf(t))}`,
    );
    lines.push(...capped(tasks, { all, more }));
    if (roadmap.questions.length) {
      lines.push(`open questions: ${roadmap.questions.length}`);
      const questions = roadmap.questions.map((q) => `  - ${all ? q : truncate(q, 100)}`);
      lines.push(...capped(questions, { all, more, limit: 4 }));
    }
    const { questions, ...summary } = roadmapObject(roadmap);
    return {
      lines,
      data: { ...summary, goal: roadmap.goal, plan: roadmap.plan, releases: roadmap.releases, questions: roadmap.questions },
      rows: roadmap.tasks.map((task) => ({ type: 'task-row', ref: roadmap.ref, ...taskRow(task) })),
    };
  },
};
