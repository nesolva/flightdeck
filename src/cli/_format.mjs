import { conflictOf } from '../index/conflict.mjs';
import { progress } from '../index/query.mjs';
import { truncate } from './_output.mjs';

// What ends the line of a row that contradicts its pull request (`conflictOf`).
export const conflictMark = (conflict) => (conflict ? ` (PR ${conflict})` : '');

// The counts are the file's. What follows them says how many of its rows a merged pull request overtook, which is
// why a roadmap can be done, or not in flight, with rows that still read open.
export function progressText(roadmap, always = false) {
  const { total, merged, inProgress } = progress(roadmap);
  const late = roadmap.tasks.filter((task) => conflictOf(task) === 'merged').length;
  return `${merged}/${total} merged${inProgress || always ? `, ${inProgress} in progress` : ''}${late ? `, ${late} not updated (PR merged)` : ''}`;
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
    path: roadmap.path,
    error: roadmap.error,
    updatedAt: new Date(roadmap.updated).toISOString(),
  };
}
