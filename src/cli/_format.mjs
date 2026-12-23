import { conflictOf } from '../index/conflict.mjs';
import { nextStep, shipCommand } from '../index/next-step.mjs';
import { progress } from '../index/query.mjs';
import { truncate } from './_output.mjs';

// What ends the line of a row that contradicts its pull request (`conflictOf`).
export const conflictMark = (conflict) => (conflict ? ` (PR ${conflict})` : '');

// The counts are the file's. What follows them says how many of its rows a merged pull request overtook, which is
// why a roadmap can be done, or not in flight, with rows that still read open.
export function progressText(roadmap, always = false) {
  const { total, merged, inProgress } = progress(roadmap);
  const late = roadmap.tasks.filter((task) => conflictOf(task) === 'merged').length;
  return `${merged}/${total} ${roadmap.own ? 'done' : 'merged'}${inProgress || always ? `, ${inProgress} in progress` : ''}${late ? `, ${late} not updated (PR merged)` : ''}`;
}

export function roadmapLine(roadmap) {
  const detail = roadmap.error
    ? truncate(roadmap.error, 90)
    : `${progressText(roadmap)}  ${truncate(roadmap.title, 60)}`;
  return `${roadmap.state.padEnd(9)}  ${roadmap.ref}  ${detail}`;
}

export function roadmapObject(roadmap) {
  return {
    type: 'roadmap',
    ref: roadmap.ref,
    state: roadmap.state,
    repo: roadmap.repo,
    project: roadmap.project,
    title: roadmap.title,
    ...progress(roadmap),
    questions: roadmap.questions.length,
    path: roadmap.own ? null : roadmap.path,
    source: roadmap.own ? 'flightdeck' : 'file',
    error: roadmap.error,
    updatedAt: new Date(roadmap.updated).toISOString(),
  };
}

// The next `gutix:ship` step of a roadmap with the command that opens it, or null. Only `roadmaps --json` and `show
// --json` carry it: `roadmapObject` does not, so the other outputs stay as they were.
export function nextObject(roadmap, sessions) {
  const next = nextStep(roadmap, { sessions });
  if (roadmap.own) return next && { ...next, command: next.step ? `fdeck plan next ${roadmap.ref} --claim` : null };
  return next && { ...next, command: next.step ? shipCommand(next.step, roadmap.path) : null };
}

const WHY = {
  'plan-not-local': 'the plan is not local',
  'pulls-unknown': 'gh did not answer, so the pull requests are unknown',
  'ship-running': 'a gutix:ship session of this step is running',
  running: 'a session is on it',
  autopilot: 'autopilot takes its tasks',
  path: 'the roadmap path has a control character',
};

// The line `show` prints before the rows, or null when there is nothing to say.
export function nextLine(next) {
  if (!next) return null;
  if (!next.step) return `next: none (${WHY[next.why] ?? next.why})`;
  return `next: ${[next.step, next.tasks.join(', ')].filter(Boolean).join(' ')} · ${next.command}`;
}
