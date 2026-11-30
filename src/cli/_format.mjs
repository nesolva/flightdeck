import { progress } from '../index/query.mjs';
import { truncate } from './_output.mjs';

// What ends the line of a row that contradicts its pull request (`conflictOf`).
export const conflictMark = (conflict) => (conflict ? ` (PR ${conflict})` : '');

export function roadmapLine(roadmap) {
  const { total, merged, inProgress } = progress(roadmap);
  const detail = roadmap.error
    ? truncate(roadmap.error, 90)
    : `${merged}/${total} merged${inProgress ? `, ${inProgress} in progress` : ''}  ${truncate(roadmap.title, 60)}`;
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
